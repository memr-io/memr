// Text with the words of a search in it set apart (bold, in the given color), for a search hit's sample of its text.
import { Text } from "react-native";
import { markWords } from "../core/mark-words";

export function Marked({ text, query, color }: { text: string; query: string; color: string }) {
  return <>{markWords(text, query).map((p, i) => (p.hit ? <Text key={i} style={{ fontWeight: "600", color }}>{p.text}</Text> : p.text))}</>;
}
