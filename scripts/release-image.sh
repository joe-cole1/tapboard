#!/usr/bin/env bash
# The image steps of a release (.github/workflows/release.yml). A registry that listens only on
# this machine holds the image between the steps, so what is published is what was tested.
#
#   release-image.sh build <version> <revision>    build this machine's platform and print its name
#   release-image.sh join                          join both platforms and print the digest
#   release-image.sh push <image> <digest> <tag>…  copy the joined image to the public registry
set -Eeuo pipefail

registry_directory="${RELEASE_REGISTRY_DIRECTORY:-${RUNNER_TEMP:?}/release-registry}"
registry="127.0.0.1:${RELEASE_REGISTRY_PORT:-5000}"
registry_container="tapboard-release-registry-${RELEASE_REGISTRY_PORT:-5000}"
builder="tapboard-release-builder"
registry_image="registry:3@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586"
buildkit_image="moby/buildkit:buildx-stable-1@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c"
sbom_image="docker/buildkit-syft-scanner:stable-1@sha256:a190379321cf51fba8c284a1834555b55e7bf58d577d574db23370461defc430"

fail() {
  printf 'Release image step failed: %s\n' "$1" >&2
  exit 1
}

start_registry() {
  [[ -z "$(docker ps --quiet --filter "name=^$registry_container\$")" ]] || return 0
  mkdir -p "$registry_directory"
  docker run --detach --rm --name "$registry_container" --user "$(id -u):$(id -g)" \
    --publish "$registry:5000" --volume "$registry_directory:/var/lib/registry" \
    "$registry_image" >/dev/null
  for ((attempt = 0; attempt < 30; attempt++)); do
    if curl --silent --fail --output /dev/null "http://$registry/v2/"; then return; fi
    sleep 1
  done
  fail "the local registry did not start"
}

digest_of() {
  docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}'
}

# The digest a published tag has, or nothing when the registry says that it doesn't exist. Any
# other answer stops the release, so a hiccup can't lead to overwriting a version.
published_digest() {
  local host="${1%%/*}" repository="${1#*/}" scheme=https headers status
  local accept="Accept: application/vnd.oci.image.index.v1+json"
  local -a authorization=()
  if [[ "$host" == ghcr.io ]]; then
    local token
    # Credentials travel over stdin, never as an argument.
    token="$(printf 'user = "token:%s"\n' "${GITHUB_TOKEN:?}" |
      curl --silent --show-error --fail --config - \
        "https://ghcr.io/token?service=ghcr.io&scope=repository:$repository:pull,push" |
      node -p 'JSON.parse(fs.readFileSync(0, "utf8")).token')"
    authorization=("header = \"Authorization: Bearer $token\"")
  else
    scheme=http
  fi
  headers="$(printf '%s\n' "${authorization[@]}" | curl --silent --show-error --head --config - \
    --header "$accept" "$scheme://$host/v2/$repository/manifests/$2")"
  status="$(sed -n '1s/^HTTP[^ ]* \([0-9]*\).*/\1/p' <<<"$headers")"
  case "$status" in
    200) sed -n 's/^docker-content-digest: *\(sha256:[0-9a-f]*\).*/\1/ip' <<<"$headers" ;;
    404) ;;
    *) fail "the registry answered ${status:-nothing} for $2" ;;
  esac
}

case "${1:-}" in
  build)
    version="${2:?}"
    revision="${3:?}"
    architecture="${RELEASE_ARCHITECTURE:-$(docker version --format '{{.Server.Arch}}')}"
    image="$registry/tapboard-$architecture:tested"
    start_registry
    docker buildx inspect "$builder" >/dev/null 2>&1 ||
      docker buildx create --name "$builder" --driver docker-container \
        --driver-opt "image=$buildkit_image" --driver-opt network=host >/dev/null
    # No cache: nothing from an earlier run can end up in a release.
    docker buildx build --builder "$builder" --no-cache --pull \
      --platform "linux/$architecture" \
      --label "org.opencontainers.image.version=$version" \
      --label "org.opencontainers.image.revision=$revision" \
      --provenance mode=max --sbom "generator=$sbom_image" \
      --tag "$image" --push . >&2
    docker pull --quiet --platform "linux/$architecture" "$image" >&2
    printf '%s\n' "$image"
    ;;
  join)
    start_registry
    docker buildx imagetools create --tag "$registry/tapboard:joined" \
      "$registry/tapboard-amd64:tested" "$registry/tapboard-arm64:tested" >&2
    platforms="$(docker buildx imagetools inspect "$registry/tapboard:joined" \
      --format '{{range .Manifest.Manifests}}{{.Platform.OS}}/{{.Platform.Architecture}} {{end}}')"
    [[ "$platforms" == *linux/amd64* && "$platforms" == *linux/arm64* ]] ||
      fail "a platform is missing"
    digest_of "$registry/tapboard:joined"
    ;;
  push)
    image="${2:?}"
    digest="${3:?}"
    shift 3
    [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ && $# -gt 0 ]] || fail "a digest and a tag are required"
    start_registry
    existing="$(published_digest "$image" "$1")"
    [[ -z "$existing" || "$existing" == "$digest" ]] ||
      fail "$1 is already published with other contents; a published version never changes"
    # The exact version first. The moving tags follow only when it arrived unchanged.
    for tag in "$@"; do
      docker buildx imagetools create --tag "$image:$tag" "$registry/tapboard@$digest" >&2
      [[ "$(digest_of "$image:$tag")" == "$digest" ]] || fail "$tag arrived with another digest"
      printf 'Published %s:%s\n' "$image" "$tag"
    done
    ;;
  *)
    fail "unknown step"
    ;;
esac
