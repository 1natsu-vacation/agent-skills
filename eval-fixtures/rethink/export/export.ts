export function extension(csv: boolean, json: boolean): string {
  if (csv) return ".csv";
  if (json) return ".json";
  return "";
}
