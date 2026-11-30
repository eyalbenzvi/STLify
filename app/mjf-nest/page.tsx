import type { Metadata } from "next";
import { NestModule } from "@/components/mjf/NestModule";

export const metadata: Metadata = {
  title: "קינון עוגות · PrintCraft",
  description: "תכנון עוגות הדפסה ל-HP Jet Fusion 5620: קינון חלקים בנפח, ריבוי עוגות וייצוא",
};

export default function MjfNestPage() {
  return <NestModule />;
}
