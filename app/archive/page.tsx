import { appPath } from "../../web/lib/app-path";
import styles from "../../web/features/timeline/timeline.module.css";

// The shared header reads the self-hosted profile when the server starts.
export const dynamic = "force-dynamic";

export const metadata = { title: "Archive — Old Models" };
export default function Page() {
  return (
    <main id="main" className={styles.page}>
      <section className="om-info">
        <p className="om-eyebrow">The collection</p>
        <h1>Archive</h1>
        <p>A living history of generative models, across media.</p>
        <ul className="om-archive-list">
          <li>
            <a href={appPath("/archive/image")}>Image ↗</a>
            <span>Explore the timeline</span>
          </li>
          <li>
            <a href={appPath("/compare")}>Compare across eras ↗</a>
            <span>Run one prompt side by side</span>
          </li>
          <li>
            <a href={appPath("/archive/video")}>Video ↗</a>
            <span>Explore the timeline</span>
          </li>
          <li>
            <a href={appPath("/archive/audio")}>Audio ↗</a>
            <span>Explore the timeline</span>
          </li>
          <li>
            Text <span>(coming soon)</span>
          </li>
        </ul>
      </section>
    </main>
  );
}
