package updater

// Reviewed archive pins. Changes must match third-party/sing-box and pass both
// security and runtime acceptance. Upstream latest is informational only.
const ApprovedVersion = "1.13.16"
const ApprovedSHA256 = "6cbf90ec4ee87122ffce09b73928fb31e763bc1c75a119f79c61d24734c78807"

// The historical pin is retained for provenance, not approved for new delivery.
// Promote a security-reviewed candidate and its source offer before enabling.
const ApprovedForDistribution = false
