export const metadata = { title: "Odak Asistanı", appleWebApp: { capable: true, title: "Odak", statusBarStyle: "default" as const } };
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" as const, themeColor: "#f7ede4" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="tr">
      <body>{children}</body>
    </html>
  );
}
