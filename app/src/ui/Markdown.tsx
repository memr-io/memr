// Markdown as React Native views: marked's lexer turns the text into tokens and each token becomes a View or Text. Nothing is
// parsed as HTML (raw HTML shows as text), so there is nothing to sanitize. [[wikilinks]] resolve through the entry's `mentions`.
// A ```mermaid block is drawn as a diagram (ui/Diagram.tsx), in its own sandboxed page.
import { Link } from "expo-router";
import { Lexer, type Token, type Tokens } from "marked";
import { Fragment, useMemo, type ReactNode } from "react";
import { Linking, Platform, ScrollView, StyleSheet, Text, View, type TextStyle } from "react-native";
import { isDiagram } from "../core/diagram";
import { columnWidths, linkTarget, linkWikis, type Mentions } from "../core/markdown";
import { Diagram } from "./Diagram";
import { radius, size, useTheme, type Theme } from "./theme";

export function Markdown({ text, mentions, compact }: { text: string; mentions?: Mentions; compact?: boolean }) {
  const t = useTheme();
  const tokens = useMemo(() => Lexer.lex(linkWikis(text, mentions), { gfm: true, breaks: true }), [text, mentions]);
  const ctx: Ctx = { t };
  return <View style={{ gap: compact ? 4 : 10 }}>{tokens.map((tok, i) => <Fragment key={i}>{block(tok, ctx)}</Fragment>)}</View>;
}

type Ctx = { t: Theme };

function block(tok: Token, c: Ctx): ReactNode {
  const { t } = c;
  switch (tok.type) {
    case "space": return null;
    case "heading": {
      const h = tok as Tokens.Heading;
      return <Text role="heading" aria-level={Math.min(h.depth + 2, 6)} style={[styles.p, { color: t.ink, fontSize: [20, 18, 16, 15, 15, 15][h.depth - 1], fontWeight: "600" }]}>{inline(h.tokens, c)}</Text>;
    }
    case "paragraph": return <Text style={[styles.p, { color: t.ink }]}>{inline((tok as Tokens.Paragraph).tokens, c)}</Text>;
    case "text": {
      const x = tok as Tokens.Text;
      return <Text style={[styles.p, { color: t.ink }]}>{x.tokens ? inline(x.tokens, c) : x.text}</Text>;
    }
    case "list": {
      const l = tok as Tokens.List;
      const start = typeof l.start === "number" ? l.start : 1;
      return (
        <View role="list" style={{ gap: 4 }}>
          {l.items.map((it, i) => (
            <View role="listitem" key={i} style={styles.li}>
              <Text style={[styles.bullet, { color: t.muted }]}>{it.task ? (it.checked ? "☑" : "☐") : l.ordered ? `${start + i}.` : "•"}</Text>
              <View style={{ flex: 1, gap: 4 }}>{it.tokens.map((x, j) => <Fragment key={j}>{block(x, c)}</Fragment>)}</View>
            </View>
          ))}
        </View>
      );
    }
    case "code": {
      const x = tok as Tokens.Code;
      const text = <Text style={[styles.code, { color: t.ink, backgroundColor: t.surface, borderColor: t.grid }]}>{x.text}</Text>;
      return isDiagram(x.lang) ? <Diagram source={x.text} fallback={text} /> : text;
    }
    case "blockquote": {
      const q = tok as Tokens.Blockquote;
      return <View style={[styles.quote, { borderLeftColor: t.axis }]}>{q.tokens.map((x, j) => <Fragment key={j}>{block(x, c)}</Fragment>)}</View>;
    }
    case "hr": return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.grid, marginVertical: 4 }} />;
    case "table": {
      // Each column gets one width for every row (from its longest cell), so the columns line up on a narrow phone; a table
      // wider than the screen scrolls sideways. Cells grow in proportion to fill a wide screen.
      const tb = tok as Tokens.Table;
      const widths = columnWidths([tb.header, ...tb.rows].map((r) => r.map((x) => plain(x.tokens))));
      const cell = (x: Tokens.TableCell, head: boolean, k: number) => (
        <Text key={k} style={[styles.cell, { flexBasis: widths[k], flexGrow: widths[k], color: t.ink, borderColor: t.grid, fontWeight: head ? "600" : "400" }]}>{inline(x.tokens, c)}</Text>
      );
      return (
        <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={{ flexGrow: 1 }}>
          <View role="table" style={[styles.table, { borderColor: t.grid }]}>
            <View role="row" style={styles.row}>{tb.header.map((x, k) => cell(x, true, k))}</View>
            {tb.rows.map((r, i) => <View role="row" key={i} style={styles.row}>{r.map((x, k) => cell(x, false, k))}</View>)}
          </View>
        </ScrollView>
      );
    }
    case "html": return <Text style={[styles.p, { color: t.ink }]}>{(tok as Tokens.HTML).text}</Text>;
    default: return "raw" in tok ? <Text style={[styles.p, { color: t.ink }]}>{tok.raw}</Text> : null;
  }
}

function inline(tokens: Token[] | undefined, c: Ctx, style?: TextStyle): ReactNode {
  if (!tokens) return null;
  const { t } = c;
  return tokens.map((tok, i) => {
    switch (tok.type) {
      case "text": {
        const x = tok as Tokens.Text;
        return x.tokens ? <Fragment key={i}>{inline(x.tokens, c, style)}</Fragment> : <Text key={i} style={style}>{decode(x.text)}</Text>;
      }
      case "escape": return <Text key={i} style={style}>{(tok as Tokens.Escape).text}</Text>;
      case "strong": return <Text key={i} style={[style, { fontWeight: "700" }]}>{inline((tok as Tokens.Strong).tokens, c)}</Text>;
      case "em": return <Text key={i} style={[style, { fontStyle: "italic" }]}>{inline((tok as Tokens.Em).tokens, c)}</Text>;
      case "del": return <Text key={i} style={[style, { textDecorationLine: "line-through" }]}>{inline((tok as Tokens.Del).tokens, c)}</Text>;
      case "codespan": return <Text key={i} style={[styles.codespan, { backgroundColor: t.surface }]}>{decode((tok as Tokens.Codespan).text)}</Text>;
      case "br": return <Text key={i}>{"\n"}</Text>;
      case "link": {
        const l = tok as Tokens.Link;
        const to = linkTarget(l.href);
        const label = inline(l.tokens, c);
        if (!to) return <Text key={i}>{label}</Text>;
        if ("missing" in to) return <Text key={i} style={{ color: t.muted }} aria-label={`${l.text} (no entry with this name yet)`}>{label}</Text>;
        if ("app" in to) return <Link key={i} href={to.app as never} style={{ color: t.accent }}>{label}</Link>;
        // react-native-web draws href/hrefAttrs as a real <a target="_blank" rel="noopener">; a phone opens the URL itself.
        const web = Platform.OS === "web" ? { href: to.url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : {};
        return <Text key={i} role="link" {...(web as object)} onPress={Platform.OS === "web" ? undefined : () => void Linking.openURL(to.url)} style={{ color: t.accent, textDecorationLine: "underline" }}>{label}</Text>;
      }
      case "image": return <Text key={i} style={{ color: t.muted }}>{(tok as Tokens.Image).text}</Text>;
      case "html": return <Text key={i} style={style}>{(tok as Tokens.HTML).text}</Text>;
      default: return <Text key={i} style={style}>{"raw" in tok ? tok.raw : ""}</Text>;
    }
  });
}

/** The text a cell shows, without its markup: what the column width is measured from. */
const plain = (tokens: Token[] | undefined): string =>
  (tokens ?? []).map((x) => ("tokens" in x && x.tokens ? plain(x.tokens) : decode("text" in x ? x.text : x.raw))).join("");

/** marked escapes &, <, >, " and ' in text tokens for HTML output; we draw text, so turn them back. */
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!);

const styles = StyleSheet.create({
  p: { fontSize: size.body, lineHeight: 22 },
  li: { flexDirection: "row", gap: 8 },
  bullet: { width: 20, textAlign: "right", fontSize: size.body, lineHeight: 22 },
  code: { fontFamily: "monospace", fontSize: 13, padding: 8, borderWidth: 1, borderRadius: radius },
  codespan: { fontFamily: "monospace", fontSize: 13 },
  quote: { borderLeftWidth: 3, paddingLeft: 10, gap: 6 },
  table: { flexGrow: 1, borderWidth: 1, borderRadius: radius },
  row: { flexDirection: "row" },
  cell: { flexShrink: 0, padding: 6, borderWidth: StyleSheet.hairlineWidth, fontSize: size.small },
});
