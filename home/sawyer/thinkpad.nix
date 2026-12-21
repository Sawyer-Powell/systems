{ config, pkgs, lib, dotfilesDir, ... }:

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
