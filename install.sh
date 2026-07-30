#!/usr/bin/env bash

if [ ! -d Downloads ]
then
    mkdir Downloads
fi
dist="$( [ "$(uname)" = "Darwin" ] && echo "macOS" || { . /etc/os-release 2>/dev/null && echo "$ID" || echo "unknown"; } )"
echo "OS detected: $dist"

if [[ $dist == "debian" ]] || [[ $dist == "ubuntu" ]]; then
    sudo apt update
    sudo apt install -y zsh tmux make cmake neofetch htop ncdu build-essential \
        libssl-dev zlib1g-dev libbz2-dev libreadline-dev libsqlite3-dev wget \
        curl llvm libncursesw5-dev xz-utils tk-dev libxml2-dev libxmlsec1-dev \
        libffi-dev liblzma-dev libncurses5-dev libgtk2.0-dev libatk1.0-dev \
        libcairo2-dev libx11-dev libxpm-dev libxt-dev ruby-dev lua5.1 \
        liblua5.1-dev libperl-dev neovim
elif [[ $dist == '"opensuse-leap"' ]]; then
    sudo zypper install -y zsh make cmake gcc-c++ gcc9 gcc9-c++ neofetch htop \
        ncdu automake bzip2 libbz2-devel xz xz-devel openssl-devel ncurses-devel \
        readline-devel zlib-devel tk-devel libffi-devel sqlite3-devel libevent-devel \
        neovim tmux
elif [[ $dist == '"opensuse-tumbleweed"' ]]; then
    sudo zypper install -y zsh make cmake neofetch tmux htop ncdu gcc gcc-c++ \
        automake bzip2 libbz2-devel xz xz-devel openssl-devel ncurses-devel \
        readline-devel zlib-devel tk-devel libffi-devel sqlite3-devel libevent-devel \
        neovim asdf
elif [[ $dist == "arch" ]]; then
    sudo pacman -Sy --needed zsh tmux make cmake neofetch htop ncdu base-devel \
        openssl zlib xz nnn python-pip neovim
elif [[ $dist == "macOS" ]]; then
    export HOMEBREW_BREW_GIT_REMOTE="https://mirrors.ustc.edu.cn/brew.git"
    export HOMEBREW_CORE_GIT_REMOTE="https://mirrors.ustc.edu.cn/homebrew-core.git"
    export HOMEBREW_BOTTLE_DOMAIN="https://mirrors.ustc.edu.cn/homebrew-bottles"
    export HOMEBREW_API_DOMAIN="https://mirrors.ustc.edu.cn/homebrew-bottles/api"
    [ ! -f "/opt/homebrew/bin/brew" ] && [ ! -f "/usr/local/bin/brew" ] && [ ! -f "/home/linuxbrew/.linuxbrew/bin/brew" ] && /bin/bash -c "$(curl -fsSL https://mirrors.ustc.edu.cn/misc/brew-install.sh)"
    brew update
    brew install tmux neofetch htop neovim asdf
fi

# ohmyzsh
touch $HOME/.zprofile
[ ! -d "$HOME/.oh-my-zsh" ] && (sh -c "$(curl -fsSL https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh)" "" --unattended || sh -c "$(curl -fsSL https://gitee.com/mirrors/oh-my-zsh/raw/master/tools/install.sh)" "" --unattended)
git clone https://github.com/zsh-users/zsh-syntax-highlighting.git ${ZSH_CUSTOM:-~/.oh-my-zsh/custom}/plugins/zsh-syntax-highlighting
git clone https://github.com/zsh-users/zsh-autosuggestions ${ZSH_CUSTOM:-~/.oh-my-zsh/custom}/plugins/zsh-autosuggestions
git clone --depth=1 https://github.com/romkatv/powerlevel10k.git ${ZSH_CUSTOM:-$HOME/.oh-my-zsh/custom}/themes/powerlevel10k
./update.sh
