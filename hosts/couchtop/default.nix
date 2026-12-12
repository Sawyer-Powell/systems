{ config, pkgs, lib, inputs, ... }:

{
  imports = [
    ./hardware-configuration.nix
    ../../nixos.nix
    inputs.pdf_ocr.nixosModules.default
    inputs.rex.nixosModules.default
    inputs.moonshine.nixosModules.default
  ];

  # ── Identity ────────────────────────────────────────
  networking.hostName = "couchtop";

  # ── Boot / hardware tuning ──────────────────────────
  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  # RDNA 4 (9070 XT) needs bleeding-edge kernel + early KMS.
  boot.kernelPackages = pkgs.linuxPackages_latest;
  boot.initrd.kernelModules = [ "amdgpu" ];

  # Bridge the external monitor's DDC/CI brightness control into the standard
  # Linux backlight interface for seamless desktop brightness control.
  boot.extraModulePackages = [ config.boot.kernelPackages.ddcci-driver ];
  boot.kernelModules = [ "i2c-dev" "ddcci" "ddcci_backlight" ];

  # Linux 6.8+ no longer provides the I2C auto-probing API used by the DDC/CI
  # driver. Discover actual DDC displays at runtime and attach only their buses;
  # I2C bus numbers are assigned dynamically and must not be hard-coded.
  systemd.services.ddcci-attach = {
    description = "Attach DDC/CI monitors to the Linux backlight interface";
    wantedBy = [ "graphical.target" ];
    before = [ "display-manager.service" ];
    after = [ "systemd-modules-load.service" "systemd-udev-settle.service" ];
    wants = [ "systemd-udev-settle.service" ];
    path = [ pkgs.ddcutil pkgs.coreutils pkgs.gawk ];
    script = ''
      set -eu

      ddcutil detect --brief 2>/dev/null \
        | awk '/I2C bus:/ { sub("^/dev/", "", $3); print $3 }' \
        | while read -r bus; do
            [ -n "$bus" ] || continue
            bus_number="''${bus#i2c-}"
            if [ ! -e "/sys/bus/i2c/devices/$bus_number-0037" ]; then
              echo "ddcci 0x37" > "/sys/bus/i2c/devices/$bus/new_device"
            fi
          done
    '';
    serviceConfig.Type = "oneshot";
  };

  # Quiet boot — straight into Steam, no text wall.
  boot.kernelParams = [ "quiet" "splash" ];
  boot.plymouth.enable = true;

  # amd-pstate-epp is already active by default on kernel 6.5+ for Zen 5;
  # setting governor to performance changes the EPP hint to the SMU for faster boost response.
  powerManagement.cpuFreqGovernor = "performance";

  # Reduce swap aggressiveness for a 32GB gaming desktop; disable proactive
  # memory compaction to eliminate background latency spikes.
  boot.kernel.sysctl = {
    "vm.swappiness" = 10;
    "vm.compaction_proactiveness" = 0;
  };

  # Tailscale mesh VPN. Authentication remains an explicit one-time
  # `sudo tailscale up` so no reusable auth key is stored in this repository.
  services.tailscale = {
    enable = true;
    openFirewall = true;
  };

  networking.firewall.interfaces."tailscale0" = {
    allowedTCPPorts = [
      8096  # Jellyfin
      47990 # Moonshine control panel (HTTPS)
    ];
    allowedUDPPorts = [
      47990 # Moonshine browser stream (WebTransport / PyroWave)
    ];
  };

  # ── Media server (Jellyfin) ─────────────────────────
  # Keep Jellyfin off the LAN/public firewall; expose only via Tailscale.
  # After `sudo tailscale up`, optionally run `sudo tailscale serve --bg 8096`
  # to wrap Jellyfin in Tailscale HTTPS (TLS 1.3 X25519MLKEM768).
  services.jellyfin = {
    enable = true;
    openFirewall = false;
    group = "media";
  };

  users.groups.media = {};
  users.users.jellyfin.extraGroups = [ "media" "render" "video" ];

  # ── PDF OCR web server ──────────────────────────────
  # Keep ocr-webserver bound to loopback and off the LAN/public firewall;
  # expose via Tailscale Service (`svc:pdf-ocr` -> https://pdf-ocr.elver-ray.ts.net).
  # OPENROUTER_API_KEY lives out-of-band in root-owned 0600 /etc/ocr-webserver/env.
  services.ocr-webserver = {
    enable = true;
    listenAddress = "127.0.0.1:3000";
    environmentFile = "/etc/ocr-webserver/env";
    openFirewall = false;
  };

  # ── Rex terminal server ─────────────────────────────
  # Expose Rex Login Server over Tailscale Serve (default HTTPS port 7297,
  # which Rex clients try automatically without conflicting with port 443).
  # Authenticates callers via Tailscale identity and opens a PAM session as sawyer.
  services.rex.loginServer = {
    enable = true;
    socketActivation = true;
    accounts.sawyer.principals = [ "tailscale:sawyerhpowell@gmail.com" ];
    defaults."tailscale:sawyerhpowell@gmail.com" = "sawyer";
    tailscaleServe.enable = true;
  };

  # Desktop file-management support: trash/network locations and removable drives.
  services.gvfs.enable = true;
  services.udisks2.enable = true;

  # ── System packages ────────────────────────────────
  environment.systemPackages = with pkgs; [
    jq
    ripgrep
    gh
    python314
    (pkgs.mpv.override { youtubeSupport = false; })
    nodejs_22
    pnpm
    ddcutil          # monitor brightness via DDC/CI
    fooyin            # local music library player with MPRIS support
    playerctl         # MPRIS media keys: play/pause/next/previous
    bibata-cursors   # Shared cursor theme for Dux Greeter and Niri

    # Niri X11 app support: Steam and other X11 apps need
    # xwayland-satellite in PATH for niri's automatic integration.
    xwayland-satellite

    dux-gop
    inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.brightness
    inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.eden
  ];

  # Keep Nerd Font families Nix-managed for terminals and shell UI.
  fonts.packages = [ pkgs.nerd-fonts.jetbrains-mono ];

  # ── Niri Wayland compositor + Dux desktop suite ────
  programs.niri.enable = true;
  systemd.user.services.niri.enableDefaultPath = false;

  programs.dux-shell.enable = true;

  services.displayManager.dux-greeter = {
    enable = true;
    compositor = {
      name = "niri";
      customConfig = ''
        output "LG Electronics LG ULTRAGEAR+ 408NTTQ8J449" {
            scale 1.5
        }

        cursor {
            xcursor-theme "Bibata-Modern-Ice"
            xcursor-size 24
        }
      '';
    };
    configHome = "/home/sawyer";
  };

  programs.dux-files = {
    enable = true;
    systemd.enable = true;
    portal.enable = true;
  };
  xdg.portal.config.niri."org.freedesktop.impl.portal.FileChooser" = [ "dfiles" ];

  programs.dux-search.enable = true;

  services.displayManager.defaultSession = "niri";

  # Password login lets PAM unlock the user's Secret Service keyring at session start.
  services.displayManager.autoLogin.enable = false;

  # ── Steam + Gaming ─────────────────────────────────
  programs.steam = {
    enable = true;
    remotePlay.openFirewall = true;
    # Work around Steam Input / Steam Controller mouse emulation on Wayland
    # by preloading libextest.so into Steam. This translates XTEST-style
    # input into uinput events, which helps when niri lacks native EIS/libei
    # emulated-input support.
    extest.enable = true;
  };

  environment.sessionVariables = {
    SDL_JOYSTICK_HIDAPI = "1";
    SDL_JOYSTICK_HIDAPI_8BITDO = "1";
  };

  programs.gamemode.enable = true;
  programs.gamescope.enable = true;

  # ── Game streaming (Moonshine) ─────────────────────
  # Headless Wayland (Smithay) streaming host for Moonlight clients.
  # Runs without an active graphical login and encodes via Vulkan Video.
  # The control panel (HTTPS + WebTransport/PyroWave UDP on 47990) has no
  # password, so allow it only over loopback and Tailscale.
  services.moonshine = {
    enable = true;
    user = "sawyer";
    uid = 1000;
    openFirewall = true;
    logFilter = "moonshine=info,moonshine::tls=error";
    settings = {
      name = "couchtop";
      ui = {
        allowed_networks = [
          "127.0.0.1/32"
          "::1/128"
          "100.64.0.0/10"
          "fd7a:115c:a1e0::/48"
        ];
        allowed_hosts = [
          "couchtop.elver-ray.ts.net"
        ];
      };
      application = [
        {
          title = "Steam Big Picture";
          command = [ "/run/current-system/sw/bin/steam" "-steamos3" "steam://open/bigpicture" ];
          steam_integration = true;
          stderr = "journal";
          pre_command = [
            [
              "${pkgs.bash}/bin/bash"
              "-c"
              "if ${pkgs.procps}/bin/pgrep -x steam >/dev/null; then /run/current-system/sw/bin/steam -shutdown &>/dev/null; for i in $(${pkgs.coreutils}/bin/seq 1 30); do ! ${pkgs.procps}/bin/pgrep -x steam >/dev/null && break; ${pkgs.coreutils}/bin/sleep 1; done; fi"
            ]
          ];
        }
      ];
    };
  };

  # ── User host-specific groups ───────────────────────
  users.users.sawyer.extraGroups = [
    "gamemode"
    "i2c"
    "media"
    "uinput"
  ];

  # DDC/CI: let i2c group members talk to monitors.
  users.groups.i2c = {};
  services.udev.extraRules = ''
    KERNEL=="i2c-[0-9]*", GROUP="i2c", MODE="0660"
    KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{idVendor}=="2dc8", ATTRS{idProduct}=="6012", MODE="0660", TAG+="uaccess", TAG+="udev-acl"
  '';

  # ── Gamepad hardware ───────────────────────────────
  hardware.xone.enable = true;              # Xbox wireless dongle
  hardware.steam-hardware.enable = true;    # udev rules + uinput for Steam Input

  system.stateVersion = "25.11";
}
