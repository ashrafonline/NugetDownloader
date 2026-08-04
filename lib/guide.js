// Single source of truth for the restore guide. It is rendered on the site by
// the lightweight Markdown component and written into every generated ZIP as
// OFFLINE-RESTORE-GUIDE.md, so the two can never drift apart.

export const GUIDE_MARKDOWN = `# Offline NuGet Package Restore Guide

## Overview

This package contains all the NuGet packages required to restore your .NET project without accessing the internet.

Follow the steps below on the machine where internet access is restricted.

---

# Step 1: Extract the ZIP

Extract the downloaded ZIP file to a location of your choice.

For example:

\`\`\`text
C:\\OfflineNuGet\\
\`\`\`

The extracted folder should contain one or more \`.nupkg\` files.

Example:

\`\`\`text
C:\\OfflineNuGet\\
    Newtonsoft.Json.13.0.3.nupkg
    Serilog.4.3.0.nupkg
    Microsoft.Extensions.Logging.9.0.0.nupkg
    ...
\`\`\`

---

# Step 2: Create a Local NuGet Source

Open a terminal (Command Prompt, PowerShell, or Terminal) and run:

\`\`\`bash
dotnet nuget add source "C:\\OfflineNuGet" --name OfflinePackages
\`\`\`

Replace \`C:\\OfflineNuGet\` with the folder where you extracted the ZIP.

If the source already exists, you can remove it first:

\`\`\`bash
dotnet nuget remove source OfflinePackages
\`\`\`

Then add it again:

\`\`\`bash
dotnet nuget add source "C:\\OfflineNuGet" --name OfflinePackages
\`\`\`

---

# Step 3: Verify the Source (Optional)

To view the configured package sources:

\`\`\`bash
dotnet nuget list source
\`\`\`

You should see something similar to:

\`\`\`text
OfflinePackages
    C:\\OfflineNuGet
\`\`\`

---

# Step 4: Restore Your Project

Open a terminal in your project or solution directory.

Run:

\`\`\`bash
dotnet restore
\`\`\`

If your project uses \`nuget.exe\` instead of the .NET SDK, run:

\`\`\`bash
nuget restore
\`\`\`

NuGet will restore packages from the local source.

---

# Step 5: Build the Project

After restore completes successfully:

\`\`\`bash
dotnet build
\`\`\`

or build the solution from Visual Studio.

---

# Visual Studio Users

Visual Studio automatically uses configured NuGet sources.

If Visual Studio was already open when you added the source:

1. Close Visual Studio.
2. Reopen the solution.
3. Restore NuGet packages.
4. Build the solution.

---

# Removing the Offline Source

If you no longer need the offline package source:

\`\`\`bash
dotnet nuget remove source OfflinePackages
\`\`\`

---

# Troubleshooting

### Package not found

Verify the offline source is configured:

\`\`\`bash
dotnet nuget list source
\`\`\`

If it is missing, add it again using Step 2.

---

### Restore still attempts to access the internet

If online package sources have higher priority or are unavailable, temporarily disable or remove them:

\`\`\`bash
dotnet nuget disable source nuget.org
\`\`\`

After completing the restore, you can enable it again:

\`\`\`bash
dotnet nuget enable source nuget.org
\`\`\`

---

### Missing packages

If restore reports that a package cannot be found, the offline package bundle may be incomplete or your project's dependencies have changed since it was generated. Generate a new offline package bundle using the latest version of your project.

---

# Requirements

* .NET SDK (recommended), or
* NuGet CLI (\`nuget.exe\`), or
* Visual Studio with NuGet support.

---

# Notes

* This package contains only NuGet packages.
* It does not modify your project files.
* The offline source can be reused for multiple projects as long as it contains the required package versions.
* You can safely remove the offline source at any time after your project has been restored.
`;

/**
 * A ready-to-drop-in nuget.config that pins restore to the extracted folder
 * only. Shipped inside the ZIP as an alternative to editing global sources.
 */
export function buildNugetConfig(sourcePath = 'C:\\OfflineNuGet') {
  return `<?xml version="1.0" encoding="utf-8"?>
<!--
  Drop this file next to your .sln / .csproj and rename it to nuget.config.
  <clear /> removes every inherited source, so restore cannot reach the
  internet at all. Update the value below to the folder you extracted to.
-->
<configuration>
  <packageSources>
    <clear />
    <add key="OfflinePackages" value="${sourcePath}" />
  </packageSources>
</configuration>
`;
}

/** Plain-text manifest of everything in the bundle. */
export function buildManifest({ projectName, framework, packages, missing = [], warnings = [] }) {
  const lines = [];
  lines.push(`Offline NuGet bundle for: ${projectName}`);
  lines.push(`Generated (UTC):          ${new Date().toISOString()}`);
  lines.push(`Resolved against:         ${framework}`);
  lines.push(`Package count:            ${packages.length}`);
  lines.push('');
  lines.push('Packages');
  lines.push('--------');

  const width = packages.reduce((max, pkg) => Math.max(max, pkg.id.length), 0);
  for (const pkg of packages) {
    const marker = pkg.direct ? '*' : ' ';
    lines.push(`${marker} ${pkg.id.padEnd(width)}  ${pkg.version}`);
  }
  lines.push('');
  lines.push('* = referenced directly by the project; the rest are transitive dependencies.');

  if (missing.length) {
    lines.push('');
    lines.push('Could not be resolved');
    lines.push('---------------------');
    for (const item of missing) {
      lines.push(`- ${item.id}: ${item.reason}`);
    }
  }

  if (warnings.length) {
    lines.push('');
    lines.push('Warnings');
    lines.push('--------');
    for (const warning of warnings) {
      lines.push(`- ${warning}`);
    }
  }

  lines.push('');
  return lines.join('\r\n');
}
