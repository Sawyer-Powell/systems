{ self, nixpkgs, systems }:

let
  lib = nixpkgs.lib;
  forAllSystems = lib.genAttrs systems;
  pkgsFor = system: import nixpkgs {
    inherit system;
    config.allowUnfree = true;
  };
in
{
  packages = forAllSystems (system:
    let
      pkgs = pkgsFor system;
    in
    {
      # OpenSpec CLI 2.4.1, matching the generated skills vendored in .agents.
      openspec = import ./custom_packages/openspec.nix { inherit pkgs; };

      # Build the pinned mont release from source for every managed platform.
      mont =
        let
          src = pkgs.fetchFromGitHub {
            owner = "Sawyer-Powell";
            repo = "mont";
            rev = "226fb177201210ec86a5724ef90aec0c4046c49d";
            hash = "sha256-T9yuySfbD9U6y2ddvr8GCP3RUGfGYVmGI8pcEkUnwSM=";
          };
        in
        pkgs.rustPlatform.buildRustPackage {
          pname = "mont";
          version = "0.3.1";
          inherit src;
          cargoLock.lockFile = "${src}/Cargo.lock";
        };
    }
    // lib.optionalAttrs (system == "x86_64-linux") {
      pi-roam = pkgs.callPackage ./custom_packages/pi-roam.nix { };

      brightness = pkgs.writeShellApplication {
        name = "brightness";
        runtimeInputs = with pkgs; [ ddcutil gnugrep ];
        text = builtins.readFile ./dotfiles/scripts/monitor-brightness;
      };
      eden = import ./custom_packages/eden-emulator.nix { inherit pkgs; };
    });

  apps = forAllSystems (system:
    lib.optionalAttrs (system == "x86_64-linux") {
      eden = {
        type = "app";
        program = "${self.packages.${system}.eden}/bin/eden";
      };
    });
}
