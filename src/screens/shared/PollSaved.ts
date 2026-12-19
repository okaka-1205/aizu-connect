import { createContext } from "react";

export const PollSaved = createContext<((eventId:string, id:string) => void) | null>(null);
