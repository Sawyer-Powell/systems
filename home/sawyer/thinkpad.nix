{ config, pkgs, lib, dotfilesDir, ... }:

let
  # Focus the Pi Voice window if open, otherwise open it in a new Firefox
  # window and float/resize it in the top-right of the focused output.
  piVoiceToggle = pkgs.writeShellScript "pi-voice-toggle" ''
    set -eu
    jq="${pkgs.jq}/bin/jq"
    url="''${PI_VOICE_URL:-http://localhost:3080/voice}"
    find_window() {
      niri msg --json windows 2>/dev/null \
        | "$jq" -r 'first(.[] | select((.title // "") | test("^Pi Voice")) | .id) // empty' 2>/dev/null \
        || true
    }
    window_id="$(find_window)"
    if [ -n "$window_id" ]; then
      niri msg action focus-window --id "$window_id" >/dev/null 2>&1 || true
      exit 0
    fi
    ${pkgs.firefox}/bin/firefox --new-window "$url" >/dev/null 2>&1 &
    window_id=""
    for _ in $(seq 1 80); do
      window_id="$(find_window)"
      if [ -n "$window_id" ]; then break; fi
      sleep 0.15
    done
    if [ -z "$window_id" ]; then exit 0; fi
    niri msg action move-window-to-floating --id "$window_id" >/dev/null 2>&1 || true
    niri msg action set-window-width --id "$window_id" 380 >/dev/null 2>&1 || true
    niri msg action set-window-height --id "$window_id" 720 >/dev/null 2>&1 || true
    size="$(niri msg --json focused-output 2>/dev/null | "$jq" -r '"\(.logical.width // 1920) \(.logical.height // 1080)"' 2>/dev/null || echo "1920 1080")"
    out_w="''${size%% *}"
    x=$(( out_w - 380 - 24 ))
    niri msg action move-floating-window --id "$window_id" -x "$x" -y 24 >/dev/null 2>&1 || true
  '';
in
{
  # ── Linux laptop desktop packages ───────────────────
  home.packages = with pkgs; [
    ghostty
    pavucontrol
  ];

  programs.bash.initExtra = ''
    alias switch="sudo nixos-rebuild switch --flake /home/sawyer/nixos-config#thinkpad"
  '';

  home.file.".zshrc".text = lib.mkAfter ''
    alias switch="sudo nixos-rebuild switch --flake /home/sawyer/nixos-config#thinkpad"
  '';

  # ThinkPad P14s Gen 3: 14" 3840x2400 panel, use 2x scale and the internal
  # display output instead of couchtop's external monitor rule.
  xdg.configFile."niri/config.kdl" = {
    force = true;
    text = builtins.replaceStrings
      [
        "@ghostty@"
        "@firefox@"
        "@playerctl@"
        "@onePassword@"
        "@cursorTheme@"
        "@cursorSize@"
        "@piVoiceToggle@"
        ''output "LG Electronics LG ULTRAGEAR+ 408NTTQ8J449" {
    scale 1.5
}''
      ]
      [
        "${pkgs.ghostty}/bin/ghostty"
        "${pkgs.firefox}/bin/firefox"
        "${pkgs.playerctl}/bin/playerctl"
        "1password"
        "Bibata-Modern-Ice"
        "24"
        "${piVoiceToggle}"
        ''output "eDP-1" {
    scale 2.0
}''
      ]
      (builtins.readFile ../../dotfiles/niri/config.kdl);
  };

  xdg.configFile."dms/plugins/DisplayOff" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfilesDir}/dms/plugins/DisplayOff";
    force = true;
  };

  # Open folders in Dux Files from browsers, launchers, and other applications.
  xdg.mimeApps = {
    enable = true;
    defaultApplications."inode/directory" = [ "dev.duxlabs.files.desktop" ];
  };
}
