import { Change, Changelog } from "@/registry/default/changelog/changelog";
import { APP_VERSION } from "../../lib/version";
import { Btn, Dialog } from "../ui";

const CHANGELOG_URL = "https://github.com/Yasliu/DoIT/blob/main/CHANGELOG.md";

/** What changed in this version, as a changelog figure. Shown once after an update. */
export function ReleaseLog({ onClose }: { onClose: () => void }) {
  const openChangelog = () => {
    void import("@tauri-apps/plugin-opener")
      .then(({ openUrl }) => openUrl(CHANGELOG_URL))
      .catch(() => window.open(CHANGELOG_URL, "_blank", "noopener,noreferrer"));
  };

  return (
    <Dialog title="what's new" onClose={onClose} width={620}>
      <Changelog version={`v${APP_VERSION}`} frame="none">
        <Change type="add">Save any open note as an A4 PDF, with its images, checklists and wide tables. The Markdown file stays as it is.</Change>
        <Change type="change">Smoother scrolling on the canvas and inside open notes.</Change>
      </Changelog>
      <div className="tm-rule-t mt-6 flex items-center justify-between pt-5">
        <Btn variant="ghost" onClick={openChangelog}>
          full changelog ↗
        </Btn>
        <Btn variant="primary" data-autofocus onClick={onClose}>
          got it
        </Btn>
      </div>
    </Dialog>
  );
}
