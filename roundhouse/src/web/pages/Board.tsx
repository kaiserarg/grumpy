import { useState } from "react";
import { Navigate, Route, Routes } from "react-router";
import { api, read, useLive } from "../lib/data.ts";
import { Button, Empty, Page, Problem } from "../ui/index.tsx";
import { AddProject } from "./board/AddProject.tsx";
import { Overview } from "./board/Overview.tsx";
import { ProjectBoard } from "./board/ProjectBoard.tsx";
import "./Board.css";

export default function Board() {
	return (
		<Routes>
			<Route index element={<Start />} />
			<Route path="overview" element={<Overview />} />
			<Route path=":project" element={<ProjectBoard />} />
			{/* A task has a route of its own, in main.tsx. */}
			<Route path="*" element={<Navigate to="/board" replace />} />
		</Routes>
	);
}

/** Where the person was last, so that "Board" in the rail goes back there. */
export const lastProject = "roundhouse.project";

function Start() {
	const board = useLive(["board"], ["projects", "tasks", "approvals"], () => read(api.board.$get()));
	const [adding, setAdding] = useState(false);
	if (board.data?.projects.length) {
		const { projects } = board.data;
		const last =
			projects.find((one) => one.id === localStorage.getItem(lastProject)) ??
			projects.find((one) => one.needsYou) ??
			projects[0]!;
		return <Navigate to={`/board/${last.id}`} replace />;
	}
	return (
		<Page title="Board">
			{board.error && <Problem error={board.error} retry={() => void board.refetch()} />}
			{board.data && (
				<Empty
					action={
						<Button look="main" onPress={() => setAdding(true)}>
							Add a project
						</Button>
					}
				>
					A project is a folder on this machine with a git repository in it. Add one, write down what should
					be done, and say how many agents may work on it. Each works on its own branch, and nothing lands
					until your checks pass and you have looked at it.
				</Empty>
			)}
			<AddProject open={adding} onClose={() => setAdding(false)} />
		</Page>
	);
}
