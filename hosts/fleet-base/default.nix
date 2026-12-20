{ ... }:

{
  imports = [
    ../../modules/fleet/base.nix
    ../../modules/fleet/disko.nix
  ];

  networking.hostName = "fleet-base";
}
