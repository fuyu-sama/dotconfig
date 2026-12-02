#!/usr/bin/env bash

DIR="$( cd "$( dirname "${BASH_SOURCE[0]}"  )" && pwd  )"
PI_DIR=$HOME/.pi/agent

# check whether dirs exist
DIRS[0]=$HOME/.pi
DIRS[1]=$PI_DIR
for i in ${DIRS[@]}
do
    if [ ! -d $i ]
    then
        mkdir $i
    fi
done

# symlink configs (pi rewrites settings.json in place, so use symlinks)
ln -f -s $DIR/settings.json $PI_DIR/settings.json
ln -f -s $DIR/permission-gate.json $PI_DIR/permission-gate.json

# ~/.pi/agent/extensions/ only holds user-authored local extensions;
# npm packages from settings.json live in ~/.pi/agent/npm/ instead
[ -d $PI_DIR/extensions ] && [ ! -L $PI_DIR/extensions ] && rm -rf $PI_DIR/extensions
ln -f -s -n $DIR/extensions $PI_DIR/extensions

# NOT backed up on purpose (secrets / local-only / caches):
#   auth.json          API keys
#   web-search.json    API key
#   models.json        local model config (ollama etc.)
#   models-store.json  model list cache
#   sessions/ missions/ npm/ pi-subagents/ pi-web-access/  runtime data
