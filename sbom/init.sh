sbom_package="${SBOM_PACKAGE:-chatbot-server-mongodb-public}"
sbom_version=$(jq -r ".version" "packages/$sbom_package/package.json")
git_commit_short=$(git rev-parse --short HEAD)
sbom_package_version="$sbom_package-$sbom_version-$git_commit_short"

generated_sbom_filename="sbom.cdx.json"
sbom_filename="$sbom_package_version.$generated_sbom_filename"
augmented_sbom_filename="sbom.augmented.json"
