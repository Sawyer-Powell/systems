{ config, pkgs, lib, inputs, ... }:

let
  # Launch a Steam game for a stream, and end the whole stream when the game
  # exits. Otherwise Steam Big Picture stays running and the client lands back
  # in it. Moonshine stops the session when this script exits.
  # A short debounce covers launcher -> game hand-offs (e.g. DOS2's launcher).
  # If the game never shows up (still updating), Steam is left running.
  # Steam for streams: same as the desktop's, minus extest. Extest turns Steam
  # Input's keyboard/mouse emulation (XTEST) into a uinput device, which the
  # nested Moonshine compositor never reads, so emulated keys/mouse vanished.
  # Without it Steam injects XTEST into the stream's own XWayland, which works.
  steamForStreams = config.programs.steam.package.override (prev: {
    extraEnv = removeAttrs (prev.extraEnv or { }) [ "LD_PRELOAD" ];
  });


  steamGameStream = pkgs.writeShellScript "moonshine-steam-game" ''
    id="$1"
    steam=${steamForStreams}/bin/steam
    pat="SteamLaunch AppId=$id( |$)"
    running() { ${pkgs.procps}/bin/pgrep -f "$pat" >/dev/null; }

    # Big Picture stays on: the in-stream Steam overlay (hold Back -> Home, for
    # Steam Input config) only works with its UI window; -silent and
    # -silent -gamepadui both left the overlay dead (tested).
    # Override per stream (no rebuild) by writing the flags to
    # ~/.config/moonshine/steam-launch-flags.
    flags="-steamos3 -bigpicture"
    [ -r "$HOME/.config/moonshine/steam-launch-flags" ] &&
      flags="$(${pkgs.coreutils}/bin/cat "$HOME/.config/moonshine/steam-launch-flags")"
    # shellcheck disable=SC2086
    "$steam" $flags "steam://rungameid/$id" &
    steam_pid=$!

    seen=0
    for _ in $(${pkgs.coreutils}/bin/seq 1 900); do
      if running; then seen=1; break; fi
      kill -0 "$steam_pid" 2>/dev/null || exit 0
      ${pkgs.coreutils}/bin/sleep 1
    done

    if [ "$seen" = 1 ]; then
      while :; do
        while running; do ${pkgs.coreutils}/bin/sleep 2; done
        ${pkgs.coreutils}/bin/sleep 8   # debounce: launcher -> game hand-off
        running || break
      done
      "$steam" -shutdown >/dev/null 2>&1
      for _ in $(${pkgs.coreutils}/bin/seq 1 30); do
        kill -0 "$steam_pid" 2>/dev/null || exit 0
        ${pkgs.coreutils}/bin/sleep 1
      done
      kill "$steam_pid" 2>/dev/null
    fi
    wait "$steam_pid"
  '';
in
{
  imports = [
    ./hardware-configuration.nix
    ../../nixos.nix
    inputs.pdf_ocr.nixosModules.default
    inputs.rex.nixosModules.default
    inputs.moonshine.nixosModules.default
    inputs.punktfunk.nixosModules.default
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

  # Headroom for heavy decompression (e.g. FitGirl installers) and GTA VI:
  # compressed zram swap first, backed by a 16 GiB swapfile on the NVMe.
  zramSwap = {
    enable = true;
    algorithm = "zstd";
    memoryPercent = 25;
  };
  swapDevices = [
    { device = "/swapfile"; size = 16384; }
  ];

  # Tailscale mesh VPN. Authentication remains an explicit one-time
  # `sudo tailscale up` so no reusable auth key is stored in this repository.
  services.tailscale = {
    enable = true;
    openFirewall = true;
  };

  networking.firewall.interfaces."tailscale0" = {
    allowedTCPPorts = [
      8096  # Jellyfin
      8081  # Calibre book server
      8791  # Backup status dashboard
      3060  # PDF OCR web server
      22000 # Syncthing
      47990 # Moonshine control panel (HTTPS)
    ];
    allowedUDPPorts = [
      22000  # Syncthing QUIC
      21027  # Syncthing local discovery
      47990 # Moonshine browser stream (WebTransport / PyroWave)
    ];
  };

  # Pi Roam is loopback-only on 8799; Tailscale Serve publishes it over HTTPS
  # at :8443 (replacing the old Pi Web proxy on 3080).
  systemd.services.tailscale-serve-pi-roam = {
    description = "Tailscale Serve proxy for Pi Roam (HTTPS 8443 -> 127.0.0.1:8799)";
    wantedBy = [ "multi-user.target" ];
    after = [ "tailscaled.service" "network-online.target" ];
    wants = [ "tailscaled.service" "network-online.target" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${pkgs.tailscale}/bin/tailscale serve --bg --https=8443 http://127.0.0.1:8799";
    };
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

  # ── Calibre book server ────────────────────────────
  # Serves the e-book library at /bigdata/calibre over the tailnet only
  # (port 8081 opened on tailscale0 above, not on the LAN/public firewall).
  # Runs as the module's `calibre-server` user; the library must be readable
  # (and writable for metadata updates) by that user.
  # trusted-ips lets tailnet clients use the built-in web upload/add-books
  # panel without auth. Its config dir is /bigdata/calibre-config, where the
  # DeACSM/DeDRM plugins and keys are installed, so uploads decrypt on import.
  # LD_LIBRARY_PATH lets DeACSM find libcrypto.
  services.calibre-server = {
    enable = true;
    libraries = [ "/bigdata/calibre" ];
    port = 8081;
    host = "0.0.0.0";
    openFirewall = false;
    extraFlags = [
      "--trusted-ips=127.0.0.1/32,::1/128,100.64.0.0/10,fd7a:115c:a1e0::/48"
    ];
  };
  systemd.services.calibre-server.environment = {
    CALIBRE_CONFIG_DIRECTORY = "/bigdata/calibre-config";
    LD_LIBRARY_PATH = "${pkgs.openssl.out}/lib";
  };
  # oscrypto's ctypes.find_library() shells out to `ld` to locate libcrypto.
  systemd.services.calibre-server.path = [ pkgs.binutils ];

  # ── PDF OCR web server ──────────────────────────────
  # Listens on all interfaces, but the firewall only opens port 3060 on
  # tailscale0 (see above), so it is reachable at http://couchtop:3060 on the
  # tailnet and not from the LAN/public internet.
  # OPENROUTER_API_KEY lives out-of-band in root-owned 0600 /etc/ocr-webserver/env.
  services.ocr-webserver = {
    enable = true;
    listenAddress = "0.0.0.0:3060";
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

  # ── Tailnet shortlinks (golink) ─────────────────────
  # Private Google-style `go/` links (http://go/<name>) on the tailnet via tsnet.
  # First-time auth: inspect `journalctl -u golink -e` for the Tailscale login URL,
  # then disable key expiry for the `go` node in Tailscale Admin.
  systemd.services.golink = {
    description = "Tailscale golink private shortlink server";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    serviceConfig = {
      DynamicUser = true;
      StateDirectory = "golink";
      WorkingDirectory = "/var/lib/golink";
      Environment = [ "HOME=/var/lib/golink" ];
      ExecStart = "${pkgs.golink}/bin/golink --hostname go --config-dir /var/lib/golink/tsnet --sqlitedb /var/lib/golink/golink.db";
      Restart = "always";
      RestartSec = "15";
    };
  };

  # Desktop file-management support: trash/network locations and removable drives.
  services.gvfs.enable = true;
  services.udisks2.enable = true;

  # ── System packages ────────────────────────────────
  environment.systemPackages = with pkgs; [
    jq
    ripgrep
    gh
    obsidian-headless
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
  # Punktfunk hosts niri through biri, the fork that adds virtual outputs, so
  # each stream gets its own display.
  programs.niri.enable = true;
  programs.niri.package = inputs.biri.packages.${pkgs.stdenv.hostPlatform.system}.default;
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

  # Headless streaming needs a niri session without anyone at the machine.
  # Auto-login starts niri (and punktfunk-host via graphical-session.target) at
  # boot; lingering is enabled in nixos.nix so the user manager comes up too.
  # Tradeoff: no password at greetd, so PAM does not unlock the login keyring
  # automatically at session start.
  services.displayManager.autoLogin = {
    enable = true;
    user = "sawyer";
  };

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
  # pixelforge encodes on the first Vulkan device with video encode, which is
  # the iGPU (no AV1). Force the RX 9070 XT (1002:7550) first so AV1 is offered.
  systemd.services.moonshine.environment = {
    MESA_VK_DEVICE_SELECT = "1002:7550";  # RX 9070 XT
    MESA_VK_DEVICE_SELECT_FORCE_DEFAULT_DEVICE = "1";
  };

  # Headless Wayland (Smithay) streaming host for Moonlight clients.
  # Runs without an active graphical login and encodes via Vulkan Video.
  # The control panel (HTTPS + WebTransport/PyroWave UDP on 47990) has no
  # password, so allow it only over loopback and Tailscale.
  services.moonshine = {
    # Temporarily disabled for Punktfunk trial (both default to port 47990).
    enable = false;
    # TEMPORARY: logs every gamepad-touchpad event (TOUCHDBG) to find why
    # trackpad motion stalls. Remove once diagnosed.
    package = inputs.moonshine.packages.${pkgs.stdenv.hostPlatform.system}.default.overrideAttrs (old: {
      patches = (old.patches or [ ]) ++ [ ./moonshine-touch-trace.patch ];
    });
    user = "sawyer";
    uid = 1000;
    openFirewall = true;
    logFilter = "moonshine=info,moonshine::tls=error";
    settings = {
      name = "couchtop";
      # Keep a stream alive this many seconds without client pings so a Deck
      # suspend/resume reattaches to the running game (default: 60).
      stream.timeout = 1800;
      # Hold Back/View on the client 0.6 s -> Home/Guide on the host, so the
      # Steam overlay / Steam Input config can be opened mid-stream.
      stream.control.gamepad.home_button.hold_ms = 600;
      # Drop the real Steam/Guide button from the client so the Deck's Steam
      # button only opens the Deck's own menu, not Steam on couchtop. The
      # hold-Back remap above still generates Home.
      stream.control.gamepad.home_button.suppress_home = true;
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
          command = [ "${steamForStreams}/bin/steam" "-steamos3" "steam://open/bigpicture" ];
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
	{
          title = "qbittorrent";
          command = [ "/etc/profiles/per-user/sawyer/bin/qbittorrent" ];
          stderr = "journal";
        }
      ];
      # Expose every installed Steam game to Moonlight as its own entry.
      # Same Steam-restart pre_command as the Big Picture app so streamed games
      # don't collide with a Steam already running on the desktop.
      application_scanner = [
        {
          type = "steam";
          library = "/home/sawyer/.local/share/Steam";
          # Wrapper ends the stream when the game exits (see steamGameStream).
          command = [ "${steamGameStream}" "{game_id}" ];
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

  # ── Game streaming (Punktfunk trial) ───────────────
  # Prefer the RX 9070 XT over the iGPU for Vulkan/PyroWave encoding, and put
  # steamForStreams (without libextest.so) ahead of system PATH so Steam Input's
  # XTestFakeButtonEvent doesn't panic inside headless gamescope.
  systemd.user.services.punktfunk-host = {
    path = lib.mkBefore [ steamForStreams ];
    environment = {
      MESA_VK_DEVICE_SELECT = "1002:7550";
      MESA_VK_DEVICE_SELECT_FORCE_DEFAULT_DEVICE = "1";
    };
  };

  services.punktfunk.host = {
    enable = true;
    # Enable Moonlight / GameStream compatibility (TCP 47984/47989/48010, UDP 47998-48000).
    gamestream = true;
    # Use the flake's prebuilt packages (same glibc 2.44 as couchtop's nixpkgs)
    # so the nix.unom.io binary cache hits instead of compiling from source.
    package = inputs.punktfunk.packages.${pkgs.stdenv.hostPlatform.system}.punktfunk-host;
    gamescopePackage = inputs.punktfunk.packages.${pkgs.stdenv.hostPlatform.system}.punktfunk-gamescope;
    users = [ "sawyer" ];
    openFirewall = true;
    desktopSession = true;
    autoStart = true;
    settings = {
      RUST_LOG = "info";
      # HDR streaming is too buggy right now; force SDR gamescope sessions.
      PUNKTFUNK_GAMESCOPE_HDR = false;
    };
  };

  # ── User host-specific groups ───────────────────────
  users.users.sawyer.extraGroups = [
    "calibre-server"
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

  # ── Obsidian Headless continuous sync ──────────────
  # Keeps the vault current on couchtop via Obsidian Sync (E2EE), without
  # running the desktop app. Do not also enable Sync in couchtop's desktop
  # Obsidian app.
  systemd.services.obsidian-headless = {
    description = "Obsidian Headless continuous vault sync";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [ pkgs.obsidian-headless ];
    environment = {
      HOME = "/home/sawyer";
    };
    serviceConfig = {
      Type = "simple";
      User = "sawyer";
      Group = "users";
      WorkingDirectory = "/bigdata/backup/documents/sawyer-vault";
      ExecStart = "${pkgs.obsidian-headless}/bin/ob sync --path /bigdata/backup/documents/sawyer-vault --continuous";
      Restart = "on-failure";
      RestartSec = "10";
    };
  };

  # ── Syncthing ──────────────────────────────────────
  # Always-on hub for the Dwarf Fortress save folder. Live game paths on the
  # Mac/Deck sync through this device; the canonical copy lives under
  # /bigdata/backup/games/df/save and is symlinked from the couchtop DF path.
  services.syncthing = {
    enable = true;
    user = "sawyer";
    group = "users";
    dataDir = "/home/sawyer";
    configDir = "/home/sawyer/.config/syncthing";
    databaseDir = "/home/sawyer/.local/state/syncthing-db";
    cert = "/bigdata/backup/syncthing/couchtop-cert.pem";
    key = "/bigdata/backup/syncthing/couchtop-key.pem";
    overrideDevices = true;
    overrideFolders = true;
    settings = {
      options = {
        globalAnnounceEnabled = false;
        localAnnounceEnabled = false;
        relaysEnabled = false;
        natEnabled = false;
        urAccepted = -1;
      };
      devices = {
        personal-macbook = {
          id = "TCAPANM-4FBJTQF-FGEGIQ4-VRIPVFP-BQDDDGQ-7TPIVIL-HM7YKHC-4YIKIQM";
          addresses = [ "tcp://100.86.20.6:22000" "dynamic" ];
        };
        metta-deck = {
          id = "6IYXRVZ-MWHYSLS-OA72O6Q-3XAM5FJ-XVK2P7J-IS6X4GT-SE2FF2T-ND44PQV";
          addresses = [ "tcp://100.64.71.70:22000" "dynamic" ];
        };
      };
      folders = {
        "df-save" = {
          path = "/bigdata/backup/games/df/save";
          label = "Dwarf Fortress saves";
          type = "sendreceive";
          devices = [ "personal-macbook" "metta-deck" ];
          ignorePatterns = [ "current" "*.tmp" ];
        };
        "personal-macbook-backups" = {
          path = "/bigdata/backup/personal-macbook-backups";
          label = "personal-macbook-backups";
          type = "sendreceive";
          devices = [ "personal-macbook" ];
          ignorePatterns = [ "(?d).DS_Store" "(?d).osxphotos_export.db*" ];
        };
      };
    };
  };

  # ── Backup to Backblaze B2 ─────────────────────────
  # Everything critical lives under /bigdata/backup; live paths are symlinks
  # managed by hosts/couchtop/backup-symlinks.sh. Restic does not follow
  # symlinks, so only the real backup root is enumerated here.
  services.restic.backups.couchtop = {
    initialize = true;
    repository = "b2:sawyer-backup:couchtop";
    passwordFile = "/etc/restic/password";
    environmentFile = "/etc/restic/env";
    paths = [
      "/bigdata/backup"
      "/etc/ssh"
      "/etc/ocr-webserver/env"
      "/var/lib/jellyfin"
      "/var/lib/private/golink"
    ];
    exclude = [
      "**/.Trash-*"
      "**/.thumbnails"
      "**/cache"
      "**/cache/**"
      "**/caches"
      "**/caches/**"
      "**/log"
      "**/log/**"
      "**/*.tmp"
    ];
    timerConfig = {
      OnCalendar = "daily";
      Persistent = true;
      RandomizedDelaySec = "30m";
    };
  };

  # ── Backup status dashboard ────────────────────────
  # Tailnet-only read-only page summarizing restic runs, snapshots, timers,
  # and approximate progress of an in-flight backup.
  systemd.services.backup-status = {
    description = "Restic backup status dashboard";
    wantedBy = [ "multi-user.target" ];
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    path = [ pkgs.systemd pkgs.coreutils ];
    serviceConfig = {
      ExecStart = "${pkgs.python3}/bin/python3 ${./backup-status.py}";
      Restart = "on-failure";
      RestartSec = "5s";
    };
  };

  # Prune weekly and verify a sample monthly so the daily backup stays short.
  systemd.services.restic-prune-couchtop = {
    description = "Prune old restic backups";
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "/run/current-system/sw/bin/restic-couchtop forget --prune --keep-daily 7 --keep-weekly 4 --keep-monthly 12";
    };
  };
  systemd.timers.restic-prune-couchtop = {
    wantedBy = [ "timers.target" ];
    timerConfig = { OnCalendar = "weekly"; Persistent = true; RandomizedDelaySec = "1h"; };
  };
  systemd.services.restic-check-couchtop = {
    description = "Verify restic backup data";
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "/run/current-system/sw/bin/restic-couchtop check --read-data-subset=1/20";
    };
  };
  systemd.timers.restic-check-couchtop = {
    wantedBy = [ "timers.target" ];
    timerConfig = { OnCalendar = "monthly"; Persistent = true; RandomizedDelaySec = "1h"; };
  };

  # Install and run the symlink manifest after the backup tree is present.
  system.activationScripts.backupSymlinks = {
    deps = [ "users" ];
    text = ''
      if [ -d /bigdata/backup ]; then
        ${pkgs.coreutils}/bin/install -m 0755 ${./backup-symlinks.sh} /bigdata/backup/symlink.sh
        ${pkgs.bash}/bin/bash /bigdata/backup/symlink.sh
      fi
    '';
  };

  system.stateVersion = "25.11";
}
