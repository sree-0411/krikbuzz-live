import type { Metadata } from "next";
import { AdminPanel } from "@/components/AdminPanel";

export const metadata: Metadata = { title: "Admin · Krikbuzz Live" };

export default function AdminPage() {
  return <AdminPanel />;
}
