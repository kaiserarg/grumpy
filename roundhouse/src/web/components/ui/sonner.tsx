import { Toaster as Sonner, type ToasterProps } from "sonner";

/** shadcn's, without next-themes: our colors change by themselves, so there is no theme to hand over. */
const Toaster = (props: ToasterProps) => (
	<Sonner
		closeButton
		style={
			{
				"--normal-bg": "var(--popover)",
				"--normal-text": "var(--popover-foreground)",
				"--normal-border": "var(--border)",
				"--border-radius": "var(--radius)",
			} as React.CSSProperties
		}
		{...props}
	/>
);

export { Toaster };
