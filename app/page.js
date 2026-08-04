import Bundler from './components/Bundler';
import Markdown from './components/Markdown';
import { GUIDE_MARKDOWN } from '@/lib/guide';

export default function Home() {
  return (
    <main className="shell">
      <header className="masthead">
        <p className="eyebrow">Offline NuGet Bundler</p>
        <h1>Restore a .NET project on a machine that cannot reach nuget.org</h1>
        <p>
          Upload a <code>.csproj</code>. Every <code>PackageReference</code> is resolved here on the server, the full
          transitive dependency graph is walked, and each <code>.nupkg</code> is downloaded and streamed back to you as a
          single ZIP. Nothing on your side ever contacts nuget.org.
        </p>
      </header>

      <Bundler />

      <section className="guide">
        <h2 style={{ fontSize: 13, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-faint)', marginTop: 40 }}>
          Technical guide
        </h2>
        <div className="toc">
          <a href="#step-1-extract-the-zip">1. Extract</a>
          <a href="#step-2-create-a-local-nuget-source">2. Local source</a>
          <a href="#step-3-verify-the-source-optional">3. Verify</a>
          <a href="#step-4-restore-your-project">4. Restore</a>
          <a href="#step-5-build-the-project">5. Build</a>
          <a href="#troubleshooting">Troubleshooting</a>
        </div>
        <Markdown source={GUIDE_MARKDOWN} />
      </section>
    </main>
  );
}
