// Reading again what could not be read for want of a connection. A phone loses its connection all the time, and what failed meanwhile
// should be there when it is back, without looking for a button.
import { useQueryClient, type Query } from "@tanstack/react-query";
import { useEffect } from "react";
import { AppState } from "react-native";
import { unreached } from "../lib/net.js";

/** The phone app: reads again what never arrived, when the app is opened or another screen is (`place`), when anything else gets
 *  through, and now and then. */
export function useReadAgain(place: string) {
  const qc = useQueryClient();
  useEffect(() => {
    const again = () => void qc.refetchQueries({ type: "active", predicate: (q: Query) => q.state.fetchStatus === "idle" && unreached(q.state.error) }, { cancelRefetch: false });
    again();
    const app = AppState.addEventListener("change", (s) => { if (s === "active") again(); });
    const got = qc.getQueryCache().subscribe((e) => { if (e.type === "updated" && e.action.type === "success") again(); });
    const now = setInterval(() => { if (AppState.currentState === "active") again(); }, 20_000);
    return () => { app.remove(); got(); clearInterval(now); };
  }, [qc, place]);
}
