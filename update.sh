#!/usr/bin/env bash
#
# Updates Docmost Desktop: fetches the newest Electron (and with it the newest
# Chromium), builds a new RPM and installs it.
#
# Keep this file in the docmost-desktop source folder, next to package.json.
#
#   ./update.sh            update if a newer Electron exists, then install
#   ./update.sh --check    only show whether an update exists
#   ./update.sh --build    build the RPM, but do not install it
#   ./update.sh --force    rebuild even if Electron is already up to date
#
# Options can be combined, for example: ./update.sh --force --build

# Stop at the first error, on unset variables, and on errors inside pipes.
set -euo pipefail

# ---------------------------------------------------------------- options ---

check_only=false
install=true
force=false

for arg in "$@"; do
  case "$arg" in
    --check) check_only=true ;;
    --build) install=false ;;
    --force) force=true ;;
    -h | --help) sed -n '3,14s/^# \{0,1\}//p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (see --help)" >&2; exit 2 ;;
  esac
done

# ----------------------------------------------------------------- checks ---

# Build as a normal user. Only the installation at the end needs root, and the
# script calls sudo for that single step.
if [[ $EUID -eq 0 ]]; then
  echo "Please run this without sudo. It asks for your password when needed." >&2
  exit 1
fi

# Work in the folder this script is in, no matter where it was started from.
cd "$(dirname "$(readlink -f "$0")")"

if [[ ! -f package.json ]] || ! grep -q '"name": "docmost-desktop"' package.json; then
  echo "This script has to be in the docmost-desktop source folder." >&2
  exit 1
fi

# Collect everything that is missing, so there is only one message to act on.
missing=()
command -v node >/dev/null || missing+=(nodejs)
command -v npm >/dev/null || missing+=(npm)
if ! $check_only; then
  # rpmbuild creates the RPM file.
  command -v rpmbuild >/dev/null || missing+=(rpm-build)
  # The packaging tool brings its own Ruby, which needs the old libcrypt.so.1.
  # Fedora no longer installs that library by default.
  [[ -e /usr/lib64/libcrypt.so.1 || -e /lib/x86_64-linux-gnu/libcrypt.so.1 ]] ||
    missing+=(libxcrypt-compat)
fi
if ((${#missing[@]})); then
  echo "Missing packages. Install them with:" >&2
  echo "  sudo dnf install ${missing[*]}" >&2
  exit 1
fi

# --------------------------------------------------------------- versions ---

# The version this source folder currently builds with.
current=$(node -p "require('./package.json').devDependencies.electron")

# The newest stable release on npm.
latest=$(npm view electron version)

echo "Electron in this folder: $current"
echo "Newest Electron:         $latest"

if [[ "$current" == "$latest" ]] && ! $force; then
  echo "Already up to date. Use --force to rebuild anyway."
  exit 0
fi

if $check_only; then
  [[ "$current" == "$latest" ]] || echo "An update is available."
  exit 0
fi

# ----------------------------------------------------------------- update ---

# Keep the old version files. If anything below fails, they are put back, so
# the next run starts from a clean state and tries the update again.
backup=$(mktemp -d)
cp package.json package-lock.json "$backup/"

finish() {
  local status=$?
  if ((status != 0)); then
    cp "$backup/package.json" "$backup/package-lock.json" .
    echo "Update failed. The version files were restored." >&2
  fi
  rm -rf "$backup"
}
trap finish EXIT

echo "Installing Electron $latest ..."
# --save-exact pins this exact version instead of a range such as ^45.0.0.
npm install --save-dev --save-exact "electron@$latest"

# Raise the app version (1.0.0 -> 1.0.1). Without this, dnf would see the same
# version again and skip the installation.
npm version patch --no-git-tag-version >/dev/null
version=$(node -p "require('./package.json').version")

echo "Running the tests ..."
npm test

# ------------------------------------------------------------------ build ---

echo "Building version $version ..."
# "--linux rpm" builds only the RPM and skips the AppImage, which saves time.
npx electron-builder --linux rpm --x64

rpm_file="dist/docmost-desktop-$version.x86_64.rpm"
if [[ ! -f "$rpm_file" ]]; then
  echo "The build finished, but $rpm_file is missing." >&2
  exit 1
fi
echo "Created: $PWD/$rpm_file"

# From here on the update counts as successful: a cancelled installation
# should not undo a finished build.
trap - EXIT
rm -rf "$backup"

# Remove RPMs of earlier versions, now that the new one exists.
find dist -maxdepth 1 -name 'docmost-desktop-*.rpm' ! -name "$(basename "$rpm_file")" -delete

# ---------------------------------------------------------------- install ---

if $install; then
  sudo dnf install "./$rpm_file"
  echo "Done. Quit Docmost with Ctrl+Q and start it again to use version $version."
else
  echo "Install it with: sudo dnf install \"$PWD/$rpm_file\""
fi
