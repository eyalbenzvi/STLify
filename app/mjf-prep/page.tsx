import type { Metadata } from "next";
import { PrepModule } from "@/components/mjf/PrepModule";

export const metadata: Metadata = {
  title: "הכנת חלק · PrintCraft",
  description: "הכנת חלק להדפסה ב-HP Jet Fusion 5620: בדיקות תכן, הפחתת משקל, ניקוז וחישוב חוזק",
};

export default function MjfPrepPage() {
  return <PrepModule />;
}
