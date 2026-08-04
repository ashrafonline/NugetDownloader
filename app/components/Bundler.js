'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const ACCEPTED = '.csproj,.vbproj,.fsproj,.props,.config,.xml';

export default function Bundler() {
  const [file, setFile] = useState(null);
  const [pasted, setPasted] = useState('');
  const [dragging, setDragging] = useState(false);
  const [phase, setPhase] = useState('idle'); // idle | resolving | resolved | error
  const [project, setProject] = useState(null);
  const [log, setLog] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);

  const inputRef = useRef(null);
  const formRef = useRef(null);
  const manifestRef = useRef(null);
  const logRef = useRef(null);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  const reset = () => {
    setPhase('idle');
    setProject(null);
    setLog([]);
    setResult(null);
    setError('');
  };

  const chooseFile = (selected) => {
    if (!selected) return;
    setFile(selected);
    setPasted('');
    reset();
  };

  const onDrop = useCallback((event) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer?.files?.[0];
    if (dropped) chooseFile(dropped);
  }, []);

  const analyse = async () => {
    setPhase('resolving');
    setError('');
    setLog([]);
    setResult(null);
    setProject(null);

    try {
      let response;
      if (file) {
        const form = new FormData();
        form.append('file', file);
        response = await fetch('/api/resolve', { method: 'POST', body: form });
      } else {
        response = await fetch('/api/resolve', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: pasted, fileName: 'Pasted.csproj' }),
        });
      }

      if (!response.ok && !response.body) {
        const message = await response.text();
        throw new Error(message || `Request failed with status ${response.status}`);
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const payload = await response.json();
        throw new Error(payload.message || 'The project file could not be processed.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finished = null;

      // NDJSON: one event per line, flushed as the server discovers packages.
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;

          let event;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }

          if (event.type === 'project') {
            setProject(event);
          } else if (event.type === 'package') {
            setLog((previous) => [...previous, event]);
          } else if (event.type === 'done') {
            finished = event;
          } else if (event.type === 'error') {
            throw new Error(event.message);
          }
        }
      }

      if (!finished) throw new Error('The connection closed before resolution finished.');
      setResult(finished);
      setPhase('resolved');
    } catch (failure) {
      setError(failure.message || 'Something went wrong.');
      setPhase('error');
    }
  };

  // Submitting a real form (rather than fetch + blob) lets the browser stream
  // the ZIP straight to disk, so a 500 MB bundle never sits in a JS variable.
  const download = () => {
    if (!result) return;
    manifestRef.current.value = JSON.stringify({
      projectName: result.projectName,
      framework: result.framework,
      warnings: result.warnings,
      packages: result.packages.map((pkg) => ({
        id: pkg.id,
        version: pkg.version,
        direct: pkg.direct,
      })),
    });
    formRef.current.submit();
    setDownloading(true);
    setTimeout(() => setDownloading(false), 4000);
  };

  const canAnalyse = (Boolean(file) || pasted.trim().length > 0) && phase !== 'resolving';
  const directCount = result ? result.packages.filter((pkg) => pkg.direct).length : 0;

  return (
    <>
      <section className="panel">
        <h2>1. Provide your project file</h2>
        <p className="panel-hint">
          A <code>.csproj</code>, <code>Directory.Packages.props</code> or <code>packages.config</code>. The file is read
          in memory to extract package references and is never stored.
        </p>

        <div
          className="dropzone"
          data-active={dragging}
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <div className="dropzone-title">Drop a project file here, or click to browse</div>
          <div className="dropzone-sub">{ACCEPTED.replace(/,/g, '  ')}</div>
          {file ? (
            <div className="file-chip">
              <span>{file.name}</span>
              <span style={{ color: 'var(--text-faint)' }}>{formatBytes(file.size)}</span>
            </div>
          ) : null}
        </div>

        <input
          ref={inputRef}
          type="file"
          accept={ACCEPTED}
          hidden
          onChange={(event) => chooseFile(event.target.files?.[0])}
        />

        <div className="divider-or">or paste the XML</div>

        <textarea
          className="paste"
          spellCheck={false}
          placeholder={'<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n  </PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include="Serilog" Version="4.3.0" />\n  </ItemGroup>\n</Project>'}
          value={pasted}
          onChange={(event) => {
            setPasted(event.target.value);
            if (event.target.value) setFile(null);
            reset();
          }}
        />

        <div className="button-row">
          <button type="button" className="btn-primary" disabled={!canAnalyse} onClick={analyse}>
            {phase === 'resolving' ? 'Resolving…' : 'Resolve dependencies'}
          </button>
          {file || pasted ? (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setFile(null);
                setPasted('');
                if (inputRef.current) inputRef.current.value = '';
                reset();
              }}
            >
              clear
            </button>
          ) : null}
        </div>
      </section>

      {phase === 'error' ? (
        <div className="notice" data-kind="error">
          {error}
        </div>
      ) : null}

      {phase === 'resolving' || (project && phase !== 'idle') ? (
        <section className="panel">
          <h2>2. Walking the dependency graph</h2>
          <p className="panel-hint">
            Every <code>.nuspec</code> is read on the server and its dependencies are followed recursively, the same way{' '}
            <code>dotnet restore</code> would.
          </p>

          <div className="status-line">
            {phase === 'resolving' ? <span className="spinner" /> : null}
            <span>
              {phase === 'resolving'
                ? `${log.length} package${log.length === 1 ? '' : 's'} discovered…`
                : `${result ? result.packages.length : log.length} packages resolved`}
            </span>
          </div>

          {log.length ? (
            <div className="log" ref={logRef}>
              {log.map((entry, i) => (
                <div className="log-row" key={`${entry.id}-${i}`} data-direct={String(entry.direct)}>
                  <span style={{ color: 'var(--text-faint)' }}>{entry.direct ? '→' : ' ·'}</span>
                  <span className="log-id">{entry.id}</span>
                  <span className="log-version">{entry.version}</span>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {result ? (
        <section className="panel">
          <h2>3. Download the offline bundle</h2>
          <p className="panel-hint">
            The ZIP is assembled on the server and streamed to you. The restore guide and a manifest are included inside
            it.
          </p>

          <div className="stats">
            <div className="stat">
              <div className="stat-label">Project</div>
              <div className="stat-value">{result.projectName}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Resolved for</div>
              <div className="stat-value">{result.framework}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Direct</div>
              <div className="stat-value">{directCount}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Total packages</div>
              <div className="stat-value">{result.packages.length}</div>
            </div>
          </div>

          {result.missing?.length ? (
            <div className="notice" data-kind="warning">
              <strong>{result.missing.length} package(s) could not be resolved</strong>
              <ul>
                {result.missing.slice(0, 12).map((item, i) => (
                  <li key={i}>
                    <code>{item.id}</code> — {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {result.warnings?.length ? (
            <div className="notice" data-kind="warning">
              <strong>Notes</strong>
              <ul>
                {result.warnings.slice(0, 12).map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="package-table-wrap">
            <table className="packages">
              <thead>
                <tr>
                  <th>Package</th>
                  <th>Version</th>
                  <th>Origin</th>
                </tr>
              </thead>
              <tbody>
                {result.packages.map((pkg) => (
                  <tr key={`${pkg.id}-${pkg.version}`}>
                    <td>{pkg.id}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{pkg.version}</td>
                    <td>
                      <span className="tag" data-kind={pkg.direct ? 'direct' : 'transitive'}>
                        {pkg.direct ? 'direct' : 'transitive'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="button-row">
            <button type="button" className="btn-primary" onClick={download} disabled={downloading}>
              {downloading ? 'Preparing ZIP…' : `Download ${result.packages.length} packages as ZIP`}
            </button>
          </div>
          <p className="footnote">
            Large bundles take a moment before the browser save dialog appears — the server downloads every{' '}
            <code>.nupkg</code> from nuget.org first.
          </p>

          <form ref={formRef} action="/api/download" method="POST" target="offline-nuget-download" hidden>
            <input ref={manifestRef} type="hidden" name="manifest" />
          </form>
          <iframe title="download" name="offline-nuget-download" style={{ display: 'none' }} />
        </section>
      ) : null}
    </>
  );
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
