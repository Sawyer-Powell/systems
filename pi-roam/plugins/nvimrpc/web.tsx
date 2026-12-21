import { defineFacet } from "@earendil-works/pi-roam/v1";
import { type EntryRendererProps, entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { NvimPrompt, type NvimPromptData } from "./contract.ts";
import styles from "./nvim-prompt.module.css";

export default defineFacet((_host, self) => {
	entryRenderer(self, NvimPrompt, NvimPromptBody);
});

/** One visual prompt from Neovim: the ask, its file/range, and the selected text. */
function NvimPromptBody({ entry }: EntryRendererProps<NvimPromptData>) {
	const { file, start, end, selection, prompt } = entry.data;
	const range = start.line + ":" + start.col + "-" + end.line + ":" + end.col;
	return (
		<div className={styles.prompt}>
			{prompt === "" ? null : <p className={styles.ask}>{prompt}</p>}
			<div className={styles.context}>
				<span className={styles.file}>{file}</span>
				<span className={styles.range}>{range}</span>
				<span className={styles.lock}>selection locked</span>
			</div>
			{selection === "" ? null : <pre className={styles.selection}>{selection}</pre>}
		</div>
	);
}
