// Adding something small, in the phone's look (/add?kinds=…).
import AddSheet from "../native/AddSheet";
import { SheetPage } from "../ui/SheetPage";

export default function Add() { return <SheetPage title="Add"><AddSheet /></SheetPage>; }
