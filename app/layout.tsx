import "@flash_board/react/styles.css";
import "./style.css";
import { ClerkProvider } from "@clerk/nextjs";
export const metadata = {
  title: "Usage · Northstar",
  description: "Inspect the tokens and estimated spend behind an AI workspace.",
};
export const dynamic = "force-dynamic";
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {process.env.AUTH_PROVIDER === "clerk" ? (
          <ClerkProvider>{children}</ClerkProvider>
        ) : (
          children
        )}
      </body>
    </html>
  );
}
