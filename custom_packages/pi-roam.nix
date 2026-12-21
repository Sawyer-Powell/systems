{
  lib,
  stdenv,
  fetchurl,
}:

# Pi Roam (server + bundled Node + pi-env machine daemon) from Earendil's
# stable release channel. The upstream layout is reproduced so `pi-roam`
# finds its bundled Node, esbuild and pi-env through the build's symlinks.
# On NixOS the generic Linux binaries run through programs.nix-ld (enabled in
# nixos.nix, which also supplies alsa-lib for the voice helper).
let
  build = "202612211633";
  nodeName = "node-v26.15.1-esbuild-0.28.2-linux-x64-atomic-5d56a4356945d72d0279f4c3";
  piEnvVersion = "1.10.0-build.${build}";
  base = "https://dl.earendil.com/pi-roam/stable/files";

  nodeSrc = fetchurl {
    url = "${base}/${nodeName}.tar.gz";
    hash = "sha256-XVakNWlF1y0CefTDY5EDo5PdfRl1C92wAzI54ppUyL8=";
  };
  piEnvSrc = fetchurl {
    url = "${base}/pi-env-${piEnvVersion}-linux-x64.tar.gz";
    hash = "sha256-4rAAGpxpMm/cYtz7v0G9gUeSgJEYUmO+HXSV2UV5G1s=";
  };
  piRoamSrc = fetchurl {
    url = "${base}/pi-roam-${build}.tar.gz";
    hash = "sha256-LN8s9G65ZpTsUUGflTSto0lDjqZJ7edu4JGp5X3THCI=";
  };
in
stdenv.mkDerivation {
  pname = "pi-roam";
  version = "1.10.0";

  dontUnpack = true;

  installPhase = ''
    runHook preInstall

    install_root="$out/lib/pi-roam/install"
    build_dir="$install_root/pi-roam/${build}"
    mkdir -p "$install_root/node/${nodeName}" "$install_root/pi-env/${piEnvVersion}" "$build_dir" "$out/bin"

    tar -xzf ${nodeSrc} -C "$install_root/node/${nodeName}"
    tar -xzf ${piEnvSrc} -C "$install_root/pi-env/${piEnvVersion}"
    tar -xzf ${piRoamSrc} -C "$build_dir"

    ln -s "../../node/${nodeName}" "$build_dir/node"
    ln -s "../../pi-env/${piEnvVersion}" "$build_dir/pi-env"

    # The build's pi-env link points at the directory holding every system's
    # daemon; keep node_modules/@earendil-works/pi-env/bin pointing at it.
    rm -f "$build_dir/node_modules/@earendil-works/pi-env/bin"
    ln -s ../../../pi-env "$build_dir/node_modules/@earendil-works/pi-env/bin"

    cat > "$out/bin/pi-roam" <<EOF
#!/bin/sh
exec "$build_dir/node/bin/node" "$build_dir/node_modules/@earendil-works/pi-roam/dist/pi-roam.js" "\$@"
EOF
    chmod +x "$out/bin/pi-roam"

    runHook postInstall
  '';

  meta = {
    description = "Pi Roam: self-hosted agentic operating system / web UI for Pi";
    homepage = "https://pi.dev/roam";
    license = lib.licenses.mit;
    mainProgram = "pi-roam";
    platforms = [ "x86_64-linux" ];
  };
}
