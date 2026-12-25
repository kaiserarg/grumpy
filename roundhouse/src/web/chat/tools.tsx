import { EllipsisIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useNavigate } from "react-router";
import { api, read } from "../lib/data.ts";
import { Button, Dialog, Field, Menu, say } from "../ui/index.tsx";

const trouble = (error: unknown) => {
	say(error instanceof Error ? error.message : String(error));
};

/** Rename and delete, behind one button. */
export function Tools({ one, button }: { one: { id: string; title: string }; button?: ReactNode }) {
	const [name, setName] = useState<string | null>(null);
	const navigate = useNavigate();
	const param = { id: one.id };
	const rename = () => {
		if (!name?.trim()) return;
		read(api.chat[":id"].$patch({ param, json: { title: name } })).then(() => setName(null), trouble);
	};
	const remove = async () => {
		const here = location.pathname === `/chat/${one.id}`;
		if (here) await navigate("/chat", { flushSync: true }); // first, or the open page would read what is gone
		await read(api.chat[":id"].$delete({ param }));
		say("Conversation deleted.", {
			label: "Undo",
			run: () => {
				read(api.chat[":id"].restore.$post({ param })).then(() => {
					if (here) navigate(`/chat/${one.id}`);
				}, trouble);
			},
		});
	};
	return (
		<>
			<Menu
				button={
					button ?? (
						<Button look="bare" className="w-8 px-0" aria-label={`More for ${one.title}`}>
							<EllipsisIcon />
						</Button>
					)
				}
				items={[
					{ id: "rename", label: "Rename", onAction: () => setName(one.title) },
					{ id: "delete", label: "Delete", danger: true, onAction: () => void remove().catch(trouble) },
				]}
			/>
			<Dialog
				open={name !== null}
				onClose={() => setName(null)}
				title="Rename conversation"
				actions={
					<>
						<Button onPress={() => setName(null)}>Cancel</Button>
						<Button look="main" isDisabled={!name?.trim()} onPress={rename}>
							Rename
						</Button>
					</>
				}
			>
				<Field
					label="Name"
					value={name ?? ""}
					onChange={setName}
					autoFocus
					onKeyDown={(event) => {
						if (event.key === "Enter") rename();
						else event.continuePropagation();
					}}
				/>
			</Dialog>
		</>
	);
}
