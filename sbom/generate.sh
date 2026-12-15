#!/usr/bin/env bash
set -euo pipefail

source ./sbom/init.sh

subject_purl=""
require_components=false
case "$sbom_package" in
  chatbot-server-mongodb-public)
    cyclonedx_args=(
      --workspace mongodb-rag-core
      --workspace mongodb-chatbot-verified-answers
      --workspace mongodb-chatbot-server
      --workspace chatbot-server-mongodb-public
    )
    require_components=true
    ;;
  assistant-sdk | assistant-ui)
    cyclonedx_args=(--workspace "packages/$sbom_package")
    subject_purl=$(jq -r '"pkg:npm/\(.name | sub("^@"; "%40"))@\(.version)"' "packages/$sbom_package/package.json")
    ;;
  *)
    echo "No SBOM configuration for $sbom_package" >&2
    exit 1
    ;;
esac

echo "Generating SBOM for $sbom_package_version"

# Evergreen doesn't install dependencies, so read the lockfile instead of node_modules.
# Dev dependencies aren't shipped. Silkbomb 2.0 validates CycloneDX 1.2 to 1.6.
npx @cyclonedx/cyclonedx-npm \
  package.json \
  --output-format JSON \
  --output-file "$generated_sbom_filename" \
  --spec-version 1.6 \
  --package-lock-only \
  --omit dev \
  "${cyclonedx_args[@]}"

# cyclonedx-npm describes the workspace root, so make the package the SBOM's subject.
if [ -n "$subject_purl" ]; then
  subject_sbom=$(jq --arg purl "$subject_purl" '
    .metadata.component["bom-ref"] as $root
    | [.components[] | select(.purl == $purl)] as $subject
    | if ($subject | length) != 1 then error("Expected one \($purl) component") else . end
    | .metadata.component = $subject[0]
    | .components |= map(select(.purl != $purl))
    | .dependencies |= map(select(.ref != $root))
  ' "$generated_sbom_filename")
  printf '%s\n' "$subject_sbom" > "$generated_sbom_filename"
fi

# Only the server must list components: the UI's dependencies are all peers.
if [ "$require_components" = true ] && ! jq -e '.components | length > 0' "$generated_sbom_filename" > /dev/null; then
  echo "The SBOM for $sbom_package_version has no components" >&2
  exit 1
fi

echo "✅ Generated SBOM for $sbom_package_version in $generated_sbom_filename"
