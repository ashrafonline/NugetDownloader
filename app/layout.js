import './globals.css';

export const metadata = {
  title: 'Offline NuGet Bundler — restore .NET projects without internet access',
  description:
    'Upload a .csproj and get a ZIP containing every NuGet package it needs, including the full transitive dependency graph. All packages are fetched server-side.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
