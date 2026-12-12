import { appPath } from "../web/lib/app-path";
export default function NotFound() {
  return (
    <main id="main" className="accountPage">
      <p className="om-eyebrow">404</p>
      <h1>Page not found</h1>
      <p>This page is not available.</p>
      <p>
        <a href={appPath("/")}>Return to the sandbox</a>
      </p>
    </main>
  );
}
