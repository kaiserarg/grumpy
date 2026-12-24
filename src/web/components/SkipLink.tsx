/** The first stop for the Tab key: jumps past the menu to the element with id "content". */
export const SkipLink = () => (
	<a
		href="#content"
		className="sr-only z-50 focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
	>
		Skip to content
	</a>
);
