#!/usr/bin/env bash
# Download the pinned TexLab release for this OS/arch into .data/bin/texlab (or $1).
#
# The archive's SHA-256 is verified against the value pinned below before extraction.
# Point the API at the binary with LATEXWS_TEXLAB_PATH=<repo>/.data/bin/texlab.
#
# Usage: scripts/fetch-texlab.sh [destination]
set -euo pipefail

TEXLAB_VERSION="5.26.0"
BASE_URL="https://github.com/latex-lsp/texlab/releases/download/v${TEXLAB_VERSION}"

# sha256 of the release archives (verified by download on 2026-12-10; they also match the
# digests GitHub publishes for the release assets).
sha_for() {
  case "$1" in
    texlab-aarch64-macos.tar.gz) echo "af7972ffd230711ba04ada9b69cc32ce9111d9196ba69538062872faefdbee56" ;;
    texlab-x86_64-macos.tar.gz) echo "6091611f756b28e1a57612b130c196df4b0bb6e22dde5cf5d890578513397daf" ;;
    texlab-x86_64-linux.tar.gz) echo "8697bd5e479d4584b14b7eed5c320c80ec4e1d91ebefbb6801e6bf38e9971300" ;;
    texlab-aarch64-linux.tar.gz) echo "a85cdfcd22454b8d8550f4b0f0620c45ab51760f302fac7a12bc18a890f70f8c" ;;
    *) return 1 ;;
  esac
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="${1:-${repo_root}/.data/bin/texlab}"

os="$(uname -s)"
arch="$(uname -m)"
case "${os}" in
  Darwin) os_tag="macos" ;;
  Linux) os_tag="linux" ;;
  *) echo "unsupported OS: ${os}" >&2; exit 1 ;;
esac
case "${arch}" in
  arm64 | aarch64) arch_tag="aarch64" ;;
  x86_64 | amd64) arch_tag="x86_64" ;;
  *) echo "unsupported architecture: ${arch}" >&2; exit 1 ;;
esac

asset="texlab-${arch_tag}-${os_tag}.tar.gz"
expected="$(sha_for "${asset}")" || { echo "no pinned checksum for ${asset}" >&2; exit 1; }

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

if [[ -x "${dest}" ]] && "${dest}" --version 2>/dev/null | grep -q "${TEXLAB_VERSION}"; then
  echo "texlab ${TEXLAB_VERSION} already present at ${dest}"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT

echo "downloading ${asset} (texlab ${TEXLAB_VERSION})"
curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
  --output "${tmp}/${asset}" "${BASE_URL}/${asset}"

actual="$(sha256 "${tmp}/${asset}")"
if [[ "${actual}" != "${expected}" ]]; then
  echo "checksum mismatch for ${asset}: expected ${expected}, got ${actual}" >&2
  exit 1
fi

# The archive contains a single regular file named "texlab"; extract only that member.
mkdir "${tmp}/out"
tar -xzf "${tmp}/${asset}" -C "${tmp}/out" texlab
if [[ ! -f "${tmp}/out/texlab" || -L "${tmp}/out/texlab" ]]; then
  echo "unexpected archive layout" >&2
  exit 1
fi

mkdir -p "$(dirname "${dest}")"
install -m 0755 "${tmp}/out/texlab" "${dest}.tmp"
mv -f "${dest}.tmp" "${dest}"
echo "installed $("${dest}" --version) at ${dest}"
