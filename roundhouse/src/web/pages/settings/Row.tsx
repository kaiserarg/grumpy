import type { ReactNode } from "react";

/** One setting: what it is and does, and its control. */
export function Row({ name, about, children }: { name: string; about?: ReactNode; children: ReactNode }) {
	return (
		<div className="settings-row">
			<div className="about">
				<h2>{name}</h2>
				{about && <p>{about}</p>}
			</div>
			<div className="control">{children}</div>
		</div>
	);
}
