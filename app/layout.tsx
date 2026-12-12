import { APP_BASE_PATH, appPath } from "../web/lib/app-path";
import { localGuide } from "../web/lib/local-guide";
import type { Metadata } from "next";
import "./globals.css";
import "../web/features/navigation/menu.css";
import { selfHosted } from "../services/providers/self-hosted.mjs";
import { localSingleUser } from "../lib/accounts-config";
import { OmMenu } from "../web/features/navigation/OmMenu";

const title = "Old Models — a playable archive";
const shareTitle = "Old Models Foundation";
const description =
  "Explore historically important image-generation models on an interactive timeline.";
const shareImage = {
  url: "https://www.oldmodels.org/oldmodels-deepdream-card-v2.jpg",
  type: "image/jpeg",
  width: 1200,
  height: 630,
  alt: "White Old Models logo over a colorful DeepDream image",
};

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.OLD_MODELS_ORIGIN ?? "https://www.oldmodels.org",
  ),
  title,
  description,
  openGraph: {
    type: "website",
    siteName: "Old Models",
    url: APP_BASE_PATH || "/",
    title: shareTitle,
    description,
    images: [shareImage],
  },
  twitter: {
    card: "summary_large_image",
    title: shareTitle,
    description,
    images: [shareImage],
  },
  robots: { index: false, follow: false },
  icons: {
    icon: appPath("/brand/oldmodels-mark-favicon.ico"),
    apple: appPath("/brand/oldmodels-mark-icon.png"),
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const isLocal = selfHosted();
  const content = (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="om-site-header">
        {isLocal && (
          <a className="om-local-badge" href={localGuide()} aria-label="Local installation guide">
            Local
          </a>
        )}
        <OmMenu localSingleUser={localSingleUser} mediaEnabled={process.env.OLD_MODELS_MEDIA_ENABLED === "1"} />
      </header>
      {children}
      <footer className="om-site-footer">
        © 2026 Old Models Foundation
        <p>
          Old Models Foundation is a nonprofit organization recognized as
          tax-exempt under Section 501(c)(3) of the Internal Revenue Code.
          <br />
          EIN: 33-4443522. Donations are tax-deductible to the extent permitted by law.
        </p>
      </footer>
    </>
  );
  return (
    <html lang="en">
      <body>{content}</body>
    </html>
  );
}
