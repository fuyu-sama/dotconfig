/**
 * Permission Gate Extension
 *
 * Global guard rails for the agent:
 *  - Asks for confirmation before running dangerous bash commands.
 *  - Blocks write/edit operations on protected paths (.env, .git, node_modules, ...).
 *  - In non-interactive runs (no UI) dangerous commands are blocked by default.
 *
 * Safe-delete exemption: `rm` calls whose every target resolves inside one of
 * `safeDeleteRoots` (config file, default: empty) run without confirmation.
 *
 * Config: ~/.pi/agent/permission-gate.json (optional)
 *   {
 *     "enabled": true,
 *     "safeDeleteRoots": ["/tmp"]
 *   }
 * The file is re-read when its mtime changes, so edits apply without a restart.
 *
 * Toggle at runtime with the /permissions command.
 */

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Rule = { key: string; pattern: RegExp; label: string };

type GateConfig = {
	enabled?: boolean;
	safeDeleteRoots?: string[];
};

const CONFIG_PATH = join(homedir(), ".pi", "agent", "permission-gate.json");

const BASH_RULES: Rule[] = [
	{ key: "rm", pattern: /\brm\s+(-[a-z]*[rf][a-z]*\s+)+/i, label: "recursive/forced remove (rm -rf)" },
	{ key: "sudo", pattern: /\bsudo\b/i, label: "sudo" },
	{ key: "chmod", pattern: /\b(chmod|chown)\b[^|;&]*\b777\b/i, label: "world-writable permissions (777)" },
	{ key: "mkfs", pattern: /\bmkfs(\.\w+)?\b/i, label: "filesystem format (mkfs)" },
	{ key: "dd", pattern: /\bdd\b[^|;&]*\bof=\/dev\//i, label: "raw device write (dd of=/dev/...)" },
	{ key: "devwrite", pattern: />\s*\/dev\/(sd|nvme|disk)/i, label: "raw device write" },
	{ key: "pipeshell", pattern: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|k)?sh\b/i, label: "pipe remote script to shell" },
	{ key: "forcepush", pattern: /\bgit\s+push\b[^|;&]*(\s--force\b|\s-f\b)/i, label: "force push" },
	{ key: "resethard", pattern: /\bgit\s+reset\s+--hard\b/i, label: "git reset --hard" },
	{ key: "gitclean", pattern: /\bgit\s+clean\b[^|;&]*\s-[a-z]*[fd]/i, label: "git clean -fd" },
	{ key: "power", pattern: /\b(shutdown|reboot|halt|poweroff)\b/i, label: "system shutdown/reboot" },
	{ key: "killinit", pattern: /\bkill\s+-9\s+1\b/i, label: "kill init" },
	{ key: "forkbomb", pattern: /:\(\)\s*\{.*\}\s*;?\s*:/, label: "fork bomb" },
];

// Blocked for write/edit. Matches a path segment, not a loose substring.
const PROTECTED_RULES: Rule[] = [
	{ key: "env", pattern: /(^|[\\/])\.env(\.(?!example$|sample$|template$)[^\\/]*)?$/i, label: ".env secrets" },
	{ key: "git", pattern: /(^|[\\/])\.git([\\/]|$)/i, label: "git internals" },
	{ key: "node_modules", pattern: /(^|[\\/])node_modules([\\/]|$)/i, label: "node_modules" },
	{ key: "ssh", pattern: /(^|[\\/])\.ssh([\\/]|$)/i, label: "SSH keys" },
	{ key: "sshkey", pattern: /(^|[\\/])id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i, label: "SSH private key" },
	{ key: "creds1", pattern: /(^|[\\/])\.aws([\\/]|$)|(^|[\\/])\.npmrc$|(^|[\\/])\.pypirc$/i, label: "credentials file" },
	{ key: "creds2", pattern: /(^|[\\/])\.gnupg([\\/]|$)|(^|[\\/])\.kube([\\/]|$)|(^|[\\/])\.netrc$|(^|[\\/])\.git-credentials$/i, label: "credentials file" },
	{ key: "docker", pattern: /(^|[\\/])\.docker[\\/]config\.json$/i, label: "docker credentials" },
	{ key: "piauth", pattern: /(^|[\\/])\.pi[\\/]agent[\\/]auth\.json$/i, label: "pi auth credentials" },
	{ key: "pem", pattern: /\.(pem|key)$/i, label: "private key material" },
];

/* ------------------------------------------------------------------ config */

let cachedConfig: GateConfig = {};
let cachedConfigMtime = -1;

function loadConfig(): GateConfig {
	try {
		const mtime = statSync(CONFIG_PATH).mtimeMs;
		if (mtime === cachedConfigMtime) return cachedConfig;
		cachedConfigMtime = mtime;
		const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as unknown;
		cachedConfig = parsed && typeof parsed === "object" ? (parsed as GateConfig) : {};
	} catch {
		cachedConfig = {};
		cachedConfigMtime = -1;
	}
	return cachedConfig;
}

function safeDeleteRoots(config: GateConfig): string[] {
	const roots = Array.isArray(config.safeDeleteRoots) ? config.safeDeleteRoots : [];
	return roots
		.filter((root): root is string => typeof root === "string" && root.trim() !== "")
		.map((root) => resolve(root.replace(/^~(?=\/|$)/, homedir())));
}

/* --------------------------------------------------- safe-delete analysis */

/** Whitespace tokenizer that keeps quoted runs together. */
const tokenize = (segment: string): string[] =>
	(segment.match(/"(?:[^"\\]|\\.)*"|'[^']*'|\S+/g) ?? []).map((token) =>
		token.replace(/^(["'])([\s\S]*)\1$/, "$2").replace(/^(["'])([\s\S]*)$/, "$2").replace(/^([\s\S]*)(["'])$/, "$1"),
	);

/** True when `path` is strictly inside one of `roots` (the root itself does not count). */
function insideRoots(path: string, roots: string[]): boolean {
	return roots.some((root) => {
		const base = root.endsWith(sep) ? root.slice(0, -1) : root;
		return path !== base && path.startsWith(base + sep);
	});
}

/**
 * Conservative check: does this command only delete things inside `roots`?
 * Any shell construct that could hide a target (substitution, `~`, `..`, non-rm
 * segment mentioning rm, unparsable target) makes it return false, i.e. gate.
 */
function onlyDeletesInside(command: string, cwd: string, roots: string[]): boolean {
	if (roots.length === 0) return false;

	const segments = command.split(/(?:&&|\|\||[;&|\n])/);
	let dir = cwd;

	for (const segment of segments) {
		const tokens = tokenize(segment);
		if (tokens.length === 0) continue;

		// Command substitution / backticks in a segment that removes things could
		// hide an arbitrary target. Substitution elsewhere (e.g. `echo $(date)`) is fine.
		if (/\brm\b/.test(segment) && (/\$\(|`|\$\{/.test(segment) || tokens.some((t) => t.includes("$") || t.includes("`")))) {
			return false;
		}

		// Skip leading env assignments (FOO=bar rm ...).
		let i = 0;
		while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
		if (i >= tokens.length) continue;

		const head = tokens[i];

		if (head === "cd") {
			const target = tokens[i + 1];
			if (!target || target === "-" || target.includes("$") || target.startsWith("-")) return false;
			dir = resolve(dir, target);
			continue;
		}

		if (basename(head) !== "rm") {
			// A construct like `find ... -exec rm -rf {}` — cannot vet it, so gate.
			if (/\brm\b/.test(segment)) return false;
			continue;
		}

		const targets = tokens.slice(i + 1).filter((arg) => arg !== "--" && !arg.startsWith("-"));
		if (targets.length === 0) return false;

		for (const target of targets) {
			if (target.includes("..") || target.includes("$") || target.includes("~")) return false;
			const absolute = resolve(dir, target);
			if (!insideRoots(absolute, roots)) return false;
		}
	}

	return true;
}

/* --------------------------------------------------------------- extension */

export default function (pi: ExtensionAPI) {
	let enabled = true;

	const check = (text: string, rules: Rule[]): Rule | undefined =>
		rules.find((rule) => rule.pattern.test(text));

	pi.on("tool_call", async (event, ctx) => {
		if (!enabled) return undefined;

		if (event.toolName === "bash") {
			const command = String(event.input.command ?? "");
			const rule = check(command, BASH_RULES);
			if (!rule) return undefined;

			// Deletes confined to configured safe roots (e.g. /tmp) run unprompted.
			if (rule.key === "rm" && onlyDeletesInside(command, ctx.cwd, safeDeleteRoots(loadConfig()))) {
				return undefined;
			}

			if (!ctx.hasUI) {
				return { block: true, reason: `Blocked dangerous command (${rule.label}) in non-interactive mode` };
			}

			const choice = await ctx.ui.select(
				`⚠️  Dangerous command detected: ${rule.label}\n\n  ${command}\n\nAllow it?`,
				["Yes, run it", "No, block it"],
			);

			if (choice !== "Yes, run it") {
				ctx.ui.notify(`Blocked: ${rule.label}`, "warning");
				return { block: true, reason: `Blocked by user (${rule.label})` };
			}
			return undefined;
		}

		if (event.toolName === "write" || event.toolName === "edit") {
			const path = String(event.input.path ?? "");
			const rule = check(path, PROTECTED_RULES);
			if (!rule) return undefined;

			if (ctx.hasUI) {
				ctx.ui.notify(`Blocked write to protected path (${rule.label}): ${path}`, "warning");
			}
			return { block: true, reason: `Protected path (${rule.label}): ${path}` };
		}

		return undefined;
	});

	pi.registerCommand("permissions", {
		description: "Show or toggle the permission gate",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();

			if (arg === "reload") {
				cachedConfigMtime = -1;
				const config = loadConfig();
				if (typeof config.enabled === "boolean") enabled = config.enabled;
				ctx.ui.notify(
					`Permission gate config reloaded from ${CONFIG_PATH}\nsafe delete roots: ${safeDeleteRoots(config).join(", ") || "(none)"}`,
					"info",
				);
				return;
			}

			if (arg === "on" || arg === "off") {
				enabled = arg === "on";
			} else if (arg === "toggle") {
				enabled = !enabled;
			}

			const config = loadConfig();
			const roots = safeDeleteRoots(config);
			const state = enabled ? "ENABLED" : "DISABLED (dangerous actions run unchecked)";
			const bash = BASH_RULES.map((r) => `  - ${r.label}`).join("\n");
			const paths = PROTECTED_RULES.map((r) => `  - ${r.label}`).join("\n");

			ctx.ui.notify(
				`Permission gate: ${state}\n\nUnprompted deletes inside: ${roots.join(", ") || "(none — configured in " + CONFIG_PATH + ")"}\n\nBash rules (confirm):\n${bash}\n\nProtected paths (block):\n${paths}\n\nUsage: /permissions on|off|toggle|reload`,
				enabled ? "info" : "warning",
			);
		},
	});
}
