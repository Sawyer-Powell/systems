import { defineFacet } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import styles from "./ui-pass.module.css";

// The page hold only mounts the stylesheet; the overrides live in the CSS module's global selectors.
export default defineFacet((_host, self) => {
	pageHold(self, UiPassHold);
});

function UiPassHold() {
	return <div className={styles.style} hidden aria-hidden="true" />;
}
