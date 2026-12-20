// What a list view shows below its controls: the derived body (lib/notes-data.ts deriveNotes) as React views.
import { useState } from "react";
import { View } from "react-native";
import type { NoteRow, NotesView } from "../core/shared";
import type { useTodoActions } from "../core/notes";
import { Btn, Group, Meta } from "./bits";
import { InsideTree, PageOutline } from "./Trees";
import { TodoRow } from "./TodoRow";

/** How many rows a section shows before "Show more" (as ui/'s ROW_PAGE). */
const ROW_PAGE = 100;

function Rows({ rows, v, act }: { rows: NoteRow[]; v: NotesView; act: ReturnType<typeof useTodoActions> }) {
  const [shown, setShown] = useState(ROW_PAGE);
  const left = rows.length - shown;
  return (
    <View role="list">
      {rows.slice(0, shown).map((r) => <TodoRow key={r.id} r={r} v={v} act={act} />)}
      {left > 0 ? <View style={{ paddingTop: 8 }}><Btn text={`Show ${Math.min(left, ROW_PAGE)} more (${left} not shown)`} onPress={() => setShown((n) => n + ROW_PAGE)} /></View> : null}
    </View>
  );
}

export function NotesBody({ v, act, showDone, onShowDone }: { v: NotesView; act: ReturnType<typeof useTodoActions>; showDone: boolean; onShowDone: (on: boolean) => void }) {
  const b = v.body;
  return (
    <View style={{ gap: 4 }}>
      {v.expired.length ? (
        <>
          <Group title="Needs a decision" count={v.expired.length} />
          <Meta>These belong to events that have passed and were never finished. Nothing is deleted for you: mark each done, archive it, delete it, or open its event to move the date.</Meta>
          <Rows rows={v.expired} v={v} act={act} />
        </>
      ) : null}
      {b.type === "empty" && <Meta>{b.text}</Meta>}
      {b.type === "tree" && <InsideTree nodes={b.nodes} today={v.today} showDone={showDone} onShowDone={onShowDone} act={act} />}
      {b.type === "pages" && <PageOutline nodes={b.nodes} />}
      {b.type === "list" && <Rows rows={b.rows} v={v} act={act} />}
      {b.type === "plan" && (
        <>
          <Meta>Work through the steps in order. Everything within a step can happen at the same time.</Meta>
          {b.steps.map(({ n, rows }) => (
            <View key={n}><Group title={`Step ${n + 1}`} hint={n === 0 ? "can start now" : `after step ${n}`} /><Rows rows={rows} v={v} act={act} /></View>
          ))}
        </>
      )}
      {b.type === "open" && (
        <>
          {b.taken.length ? <><Group title="In progress" count={b.taken.length} /><Rows rows={b.taken} v={v} act={act} /></> : null}
          {b.ready.length ? <><Group title="Ready to start" count={b.ready.length} /><Rows rows={b.ready} v={v} act={act} /></> : null}
          {b.later.length ? <><Group title="Starts later" count={b.later.length} /><Rows rows={b.later} v={v} act={act} /></> : null}
          {b.waiting.length ? <><Group title="Waiting on others" count={b.waiting.length} /><Rows rows={b.waiting} v={v} act={act} /></> : null}
        </>
      )}
    </View>
  );
}
