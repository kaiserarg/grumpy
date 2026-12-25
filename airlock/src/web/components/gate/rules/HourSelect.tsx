import { useId } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
export const hourText = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** An hour of the day, in UTC. */
export function HourSelect({
	label,
	value,
	onChange,
}: {
	label: string;
	value: number;
	onChange: (hour: number) => void;
}) {
	const id = useId();
	return (
		<Field>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<NativeSelect
				id={id}
				className="w-full"
				value={value}
				onChange={(e) => onChange(Number(e.target.value))}
			>
				{HOURS.map((hour) => (
					<NativeSelectOption key={hour} value={hour}>
						{hourText(hour)}
					</NativeSelectOption>
				))}
			</NativeSelect>
		</Field>
	);
}
