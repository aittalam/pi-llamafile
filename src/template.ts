/**
 * Argument templating for llamafile model commands.
 *
 * Per SPECS §5.5.1: every literal occurrence of `{{port}}` in any args
 * element is replaced with the model's declared port. Whitespace inside
 * the braces is significant ({{port}} matches; {{ port }} does not).
 * Unknown tokens like {{model}} are left untouched.
 */
const PORT_TOKEN = "{{port}}";

export function substitutePort(args: readonly string[], port: number): string[] {
	const portStr = String(port);
	return args.map((arg) => arg.split(PORT_TOKEN).join(portStr));
}
