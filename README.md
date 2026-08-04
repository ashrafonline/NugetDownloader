# Offline NuGet Bundler

A Next.js app (JavaScript, App Router) for Vercel. A user uploads a `.csproj`; the server extracts
the project name and its `PackageReference` entries, walks the **full transitive dependency graph**
against nuget.org, downloads every `.nupkg`, and streams the lot back as a single ZIP — together
with a restore guide and a manifest.

Every nuget.org request happens **server-side**, which is the point: the machine that needs the
packages is assumed to be unable to reach nuget.org at all.

## How it works

```
  browser                        Vercel function                    nuget.org
 ─────────                      ─────────────────                  ───────────
  .csproj  ──── POST ─────►  parse PackageReference
                             resolve versions + ranges   ──────►  flat container index.json
                             read each .nuspec           ──────►  {id}/{ver}/{id}.nuspec
                             recurse until closed
           ◄─── NDJSON ────  live progress events

  "Download" ── POST ─────►  fetch every .nupkg          ──────►  {id}/{ver}/{id}.{ver}.nupkg
           ◄─── ZIP ───────  streamed, store-only
```

### Endpoints

| Route | Purpose |
| --- | --- |
| `POST /api/resolve` | Accepts the project file (multipart or JSON). Streams **NDJSON** progress: one `project` event, a `package` event per discovery, then a final `done` event with the resolved set. |
| `POST /api/download` | Accepts the resolved manifest and streams `application/zip`. The browser submits a hidden form to it so the download goes straight to disk. |

### Resolution semantics

The resolver follows what `dotnet restore` actually does:

- **Version ranges** — `1.0.0` (minimum, resolves to the *lowest* published version at or above it),
  `[1.0.0]` (exact), `[1.0,2.0)`, `(,2.0]`, and floating `*` (resolves to the highest).
- **Prereleases** participate only when the range itself names one, or when nothing stable matches.
- **Conflicts** are unified to the highest version any node in the graph asked for, and each upgrade
  is reported as a warning.
- **Framework selection** — the correct `<group targetFramework="…">` is chosen from each `.nuspec`
  using real TFM compatibility rules, so a `net472` project and a `netstandard2.0` project resolve
  the same package to different dependency sets.
- **Missing packages** never abort the run; they are collected and reported in the UI and in
  `packages.txt` inside the ZIP.

### Project file support

- SDK-style `.csproj` / `.vbproj` / `.fsproj` — `<PackageReference Include Version>` including the
  `<Version>` child-element form.
- Legacy `.csproj` with an `xmlns`, plus `<TargetFrameworkVersion>v4.7.2</TargetFrameworkVersion>`.
- `Directory.Packages.props` — `<PackageVersion>` (Central Package Management).
- `packages.config` — `<package id version />`.
- MSBuild properties (`Version="$(SerilogVersion)"`) are expanded when defined in the same file;
  otherwise the latest stable version is used and a warning is raised.

`<ProjectReference>` entries are ignored and reported — upload those projects separately.

## What lands in the ZIP

```
Contoso.Api-offline-nuget.zip
├── OFFLINE-RESTORE-GUIDE.md      the full technical guide
├── nuget.config.sample           drop-in config with <clear /> so restore cannot go online
├── packages.txt                  manifest: direct vs transitive, plus any failures
├── AutoMapper.13.0.1.nupkg
├── Azure.Core.1.38.0.nupkg
└── … one .nupkg per resolved package
```

## Running locally

```bash
npm install
npm run dev      # http://localhost:3000
```

```bash
npm run build && npm start
```

## Deploying to Vercel

Push the repo and import it — no environment variables, no build settings, no external services.
The only dependencies are `next`, `react` and `react-dom`.

```bash
vercel deploy --prod
```

### Plan limits worth knowing

Both routes declare `maxDuration = 60`, the Hobby ceiling. A 77-package graph resolves in about
9 seconds and its ~56 MB ZIP streams in about 30, so typical projects fit comfortably. Very large
graphs on very slow links can run past 60 s.

On Pro or Enterprise, raise the ceiling in both `app/api/resolve/route.js` and
`app/api/download/route.js`:

```js
export const maxDuration = 300;
```

`NUGET_SERVICE_INDEX` can be set to point at a different V3 feed (an internal mirror, for example);
it defaults to `https://api.nuget.org/v3/index.json`.

## Implementation notes

There are no runtime dependencies beyond Next and React. Four things that would normally be
libraries are implemented directly, each for a specific reason:

| Module | Why it is hand-written |
| --- | --- |
| `lib/zip.js` | Streaming, store-only ZIP writer. A `.nupkg` is already a deflated ZIP, so re-compressing buys nothing — and storing means never holding more than a few packages in memory. Emits a `ReadableStream`, with ZIP64 records added automatically past 4 GiB or 65535 entries. |
| `lib/xml.js` | ~150-line XML reader. Namespace prefixes are stripped so legacy and SDK-style csproj parse identically. Avoids shipping a parser plus a sanitiser for two well-known document shapes. |
| `lib/version.js` | NuGet's version model is SemVer 2.0 *plus* a fourth numeric field, which off-the-shelf semver libraries reject. |
| `app/components/Markdown.js` | Renders the guide from the same string that is written into the ZIP, so the two cannot drift. |

Package ids and versions coming back from the client are validated against
`/^[A-Za-z0-9._-]{1,128}$/` and `/^[A-Za-z0-9.+-]{1,64}$/` before being interpolated into any URL,
so the download endpoint cannot be steered at an arbitrary host. The project name is sanitised
before it reaches `Content-Disposition`.

Project files are read in memory and never written to disk or persisted.

## Verified

The generated bundle was tested against a real SDK:

```
dotnet restore   # nuget.config with <clear />, isolated empty NUGET_PACKAGES cache
                 # -> Restored (in 6.79 sec), exit 0
dotnet build     # -> Build succeeded. 0 Warning(s) 0 Error(s)
```

77 packages resolved from a 6-reference ASP.NET Core project, all 80 ZIP entries CRC-verified.
