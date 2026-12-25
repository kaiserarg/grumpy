import { imageTypes } from "../../shared/chat.ts";

export type Picture = { id: string; mime: (typeof imageTypes)[number]; data: string };

const longest = 2000; // models scale down anything larger, after charging for the trip
const small = 1_500_000;

const base64 = (blob: Blob) =>
	new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});

/** Reads a picture, made smaller when it is larger than a model looks at. */
export async function readPicture(file: File): Promise<Picture> {
	const known = imageTypes.find((type) => type === file.type);
	const bitmap = await createImageBitmap(file).catch(() => {
		throw new Error(`${file.name || "That"} isn't an image this browser can read.`);
	});
	const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
	const id = crypto.randomUUID();
	if (known && scale === 1 && file.size <= small) return { id, mime: known, data: await base64(file) };
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(bitmap.width * scale));
	canvas.height = Math.max(1, Math.round(bitmap.height * scale));
	const draw = canvas.getContext("2d")!;
	const to = (mime: "image/png" | "image/jpeg") =>
		new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, 0.9));
	draw.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
	// Screenshots stay sharp as PNG, if that isn't too much.
	let blob = file.type === "image/jpeg" ? null : await to("image/png");
	if (!blob || blob.size > small) {
		draw.globalCompositeOperation = "destination-over";
		draw.fillStyle = "white";
		draw.fillRect(0, 0, canvas.width, canvas.height);
		blob = await to("image/jpeg");
	}
	if (!blob) throw new Error("That image couldn't be made smaller.");
	return { id, mime: blob.type as Picture["mime"], data: await base64(blob) };
}

export const picturesIn = (data: DataTransfer | null) =>
	[...(data?.files ?? [])].filter((file) => file.type.startsWith("image/"));
