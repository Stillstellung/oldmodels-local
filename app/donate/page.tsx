import { permanentRedirect } from "next/navigation";

export default function Page() {
  // An absolute URL avoids Next.js adding the sandbox base path again.
  permanentRedirect("https://www.oldmodels.org/donate");
}
