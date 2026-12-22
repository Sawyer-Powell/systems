{ config, pkgs, lib, inputs, username, userHome, ... }:

let
  system = pkgs.stdenv.hostPlatform.system;
  piRoam = inputs.self.packages.${system}.pi-roam;
  pi = inputs.llm-agents.packages.${system}.pi;

  # Generates the Pi's mcp.json from the 1Password-backed EXA_API_KEY at
  # service start (never in the Nix store), then runs the Roam server in the
  # foreground for systemd. The Exa key rides in the URL query parameter
  # because this Pi's mcp.json does not support headers/env expansion yet.
  piRoamStart = pkgs.writeShellScript "pi-roam-start" ''
    set -eu
    cfg="$HOME/.config/pi/server/default"
    mkdir -p "$cfg"
    tmp="$(mktemp "$cfg/mcp.json.XXXXXX")"
    chmod 600 "$tmp"
    if [ -n "''${EXA_API_KEY:-}" ]; then
      ${pkgs.jq}/bin/jq -n --arg key "$EXA_API_KEY" \
        '{mcpServers:{exa:{url:("https://mcp.exa.ai/mcp?exaApiKey=" + ($key | @uri))}}}' > "$tmp"
    else
      ${pkgs.jq}/bin/jq -n '{mcpServers:{exa:{url:"https://mcp.exa.ai/mcp"}}}' > "$tmp"
    fi
    mv "$tmp" "$cfg/mcp.json"
    exec ${piRoam}/bin/pi-roam server
  '';

  # Runs a bash command inside an unprivileged bubblewrap sandbox confined to
  # the session folder: read-only system paths, workspace writable, ephemeral
  # /tmp, cleared environment, no home, and no network.
  piSandbox = pkgs.writeShellApplication {
    name = "pi-sandbox";
    runtimeInputs = [
      pkgs.bash
      pkgs.bubblewrap
      pkgs.coreutils
    ];
    text = ''
      ws=""
      b64=""
      while [ "$#" -gt 0 ]; do
        case "$1" in
          --workspace)
            ws="''${2:-}"
            shift 2
            ;;
          --b64)
            b64="''${2:-}"
            shift 2
            ;;
          *)
            echo "pi-sandbox: unexpected argument: $1" >&2
            exit 2
            ;;
        esac
      done
      if [ -z "$ws" ] || [ ! -d "$ws" ]; then
        echo "pi-sandbox: missing workspace: $ws" >&2
        exit 2
      fi
      ws="$(realpath -e -- "$ws")"
      case "$ws" in
        /home/sawyer | /home/sawyer/*) ;;
        *)
          echo "pi-sandbox: workspace outside /home/sawyer: $ws" >&2
          exit 2
          ;;
      esac
      case "$ws" in
        /home/sawyer | /home/sawyer/.ssh | /home/sawyer/.ssh/* | /home/sawyer/.config/pi | /home/sawyer/.config/pi/* | /home/sawyer/.pi | /home/sawyer/.pi/* | /home/sawyer/.local/share/pi | /home/sawyer/.local/share/pi/* | /home/sawyer/.gnupg | /home/sawyer/.gnupg/*)
          echo "pi-sandbox: workspace is a protected directory: $ws" >&2
          exit 2
          ;;
      esac
      if [ -z "$b64" ]; then
        echo "pi-sandbox: missing command" >&2
        exit 2
      fi
      cmd="$(printf '%s' "$b64" | base64 -d)"
      exec bwrap \
        --unshare-all --die-with-parent --new-session \
        --ro-bind /nix /nix \
        --ro-bind /run/current-system /run/current-system \
        --ro-bind /etc /etc \
        --ro-bind /bin /bin \
        --dir /usr/bin \
        --ro-bind /usr/bin/env /usr/bin/env \
        --dev /dev \
        --proc /proc \
        --tmpfs /tmp \
        --bind "$ws" "$ws" \
        --chdir "$ws" \
        --clearenv \
        --setenv HOME /tmp \
        --setenv USER sawyer \
        --setenv PATH /run/current-system/sw/bin:/etc/profiles/per-user/sawyer/bin \
        -- /run/current-system/sw/bin/bash -c "$cmd"
    '';
  };

  path = lib.makeBinPath [
    pkgs.bash
    pkgs.coreutils
    pkgs.curl
    pkgs.dtach
    pkgs.fd
    pkgs.git
    pkgs.jq
    pkgs.openssh
    pkgs.ripgrep
    pkgs.uv
    pi
  ];
in
{
  home.packages = [ piRoam piSandbox ];

  # Pi Roam config (read-only; configured by Nix / dotfiles).
  home.file.".config/pi/server/default/models.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/config/models.json";
    force = true;
  };
  # Global AGENTS.md for Pi's agents (this machine's Rex host `macbook` etc.).
  home.file.".config/pi/AGENTS.md" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/AGENTS.md";
    force = true;
  };
  home.file.".config/pi/bin/rex-discover" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/bin/rex-discover";
    force = true;
  };
  home.file.".config/pi/bin/nvimrpc-relay" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/bin/nvimrpc-relay";
    force = true;
  };
  home.file.".config/pi/skills/ytcurate" = {
    source = config.lib.file.mkOutOfStoreSymlink "/home/sawyer/repos/ytcurate/skills/ytcurate";
    force = true;
  };
  home.file.".config/pi/plugins/voice" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/plugins/voice";
    force = true;
  };
  home.file.".config/pi/plugins/ytcurate" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/plugins/ytcurate";
    force = true;
  };
  home.file.".config/pi/plugins/nvimrpc" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/plugins/nvimrpc";
    force = true;
  };
  home.file.".config/pi/plugins/sign-in-code" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/plugins/sign-in-code";
    force = true;
  };
  home.file.".config/pi/plugins/ui-pass" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/plugins/ui-pass";
    force = true;
  };
  home.file.".config/pi/plugins/sandbox" = {
    source = config.lib.file.mkOutOfStoreSymlink "${userHome}/nixos-config/pi-roam/plugins/sandbox";
    force = true;
  };

  systemd.user.services.pi-roam = {
    Unit = {
      Description = "Pi Roam server";
      After = [ "network-online.target" ];
      Wants = [ "network-online.target" ];
    };
    Service = {
      WorkingDirectory = userHome;
      ExecStart = "${piRoamStart}";
      EnvironmentFile = [
        "%h/.config/pi/openrouter-api.env"
        "-%h/.config/pi/exa-api.env"
      ];
      Environment = [
        "HOME=${userHome}"
        "PI_VOICE_PI_BIN=${pi}/bin/pi"
        "PATH=${path}:/etc/profiles/per-user/${username}/bin:/run/current-system/sw/bin"
      ];
      Restart = "on-failure";
      RestartSec = 5;
      TimeoutStopSec = 30;
    };
    Install.WantedBy = [ "default.target" ];
  };

  systemd.user.services.nvimrpc-relay = {
    Unit = {
      Description = "nvimrpc tailnet plain-TCP relay to Pi Roam";
      After = [ "network-online.target" ];
      Wants = [ "network-online.target" ];
    };
    Service = {
      ExecStart = "${pkgs.nodejs}/bin/node ${userHome}/nixos-config/pi-roam/bin/nvimrpc-relay";
      Environment = [
        "HOME=${userHome}"
        "PATH=/etc/profiles/per-user/${username}/bin:/run/current-system/sw/bin"
      ];
      Restart = "on-failure";
      RestartSec = 5;
    };
    Install.WantedBy = [ "default.target" ];
  };

  # Retire the old Pi Web service; Roam replaces it.
  home.activation.stopPiWeb = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    run ${pkgs.systemd}/bin/systemctl --user stop pi-web.service >/dev/null 2>&1 || true
  '';
}
