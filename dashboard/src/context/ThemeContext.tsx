import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import {
  getThemeTokens,
  getChartPalette,
  type ThemeTokens,
  type ChartPaletteTokens,
} from "../theme/index.ts";

export type ThemeOption = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export interface CustomThemeColors {
  primary: string;
  primaryForeground: string;
  teal: string;
  success: string;
  danger: string;
}

export interface ThemePreset {
  id: string;
  name: string;
  colors: CustomThemeColors;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "knowvya-blue",
    name: "Knowvya Blue",
    colors: { primary: "#0EA5E9", primaryForeground: "#FFFFFF", teal: "#0F766E", success: "#059669", danger: "#DC2626" },
  },
  {
    id: "amber-gold",
    name: "Amber Gold",
    colors: { primary: "#F59E0B", primaryForeground: "#1C1917", teal: "#0F766E", success: "#047857", danger: "#B91C1C" },
  },
  {
    id: "emerald",
    name: "Emerald",
    colors: { primary: "#10B981", primaryForeground: "#FFFFFF", teal: "#0D9488", success: "#059669", danger: "#E11D48" },
  },
  {
    id: "royal-indigo",
    name: "Royal Indigo",
    colors: { primary: "#6366F1", primaryForeground: "#FFFFFF", teal: "#0EA5E9", success: "#10B981", danger: "#EF4444" },
  },
  {
    id: "violet",
    name: "Violet",
    colors: { primary: "#8B5CF6", primaryForeground: "#FFFFFF", teal: "#14B8A6", success: "#10B981", danger: "#F43F5E" },
  },
  {
    id: "crimson-rose",
    name: "Rose",
    colors: { primary: "#F43F5E", primaryForeground: "#FFFFFF", teal: "#0D9488", success: "#10B981", danger: "#DC2626" },
  },
];

interface ThemeContextType {
  theme: ThemeOption;
  resolvedTheme: ResolvedTheme;
  isDark: boolean;
  tokens: ThemeTokens;
  chartPalette: ChartPaletteTokens;
  setTheme: (theme: ThemeOption) => void;
  toggleTheme: () => void;
  customColors: CustomThemeColors | null;
  setCustomColors: (colors: CustomThemeColors) => void;
  resetCustomColors: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const STORAGE_KEY = "saba_art_theme";
const CUSTOM_THEME_KEY = "knowvya_custom_theme";

function applyCustomCssVars(colors: CustomThemeColors | null) {
  const root = document.documentElement.style;
  const props = [
    "--primary",
    "--primary-foreground",
    "--primary-text",
    "--primary-soft",
    "--ring",
    "--teal",
    "--success",
    "--danger",
  ];
  if (!colors) {
    props.forEach((p) => root.removeProperty(p));
    return;
  }
  root.setProperty("--primary", colors.primary);
  root.setProperty("--primary-foreground", colors.primaryForeground);
  root.setProperty("--primary-text", colors.primary);
  root.setProperty("--primary-soft", `color-mix(in srgb, ${colors.primary} 14%, transparent)`);
  root.setProperty("--ring", colors.primary);
  root.setProperty("--teal", colors.teal);
  root.setProperty("--success", colors.success);
  root.setProperty("--danger", colors.danger);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeOption>(() => {
    const saved = localStorage.getItem(STORAGE_KEY) as ThemeOption | null;
    return saved === "dark" || saved === "system" ? saved : "light";
  });

  const [customColors, setCustomColorsState] = useState<CustomThemeColors | null>(() => {
    try {
      const raw = localStorage.getItem(CUSTOM_THEME_KEY);
      return raw ? (JSON.parse(raw) as CustomThemeColors) : null;
    } catch {
      return null;
    }
  });

  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>("light");

  useEffect(() => {
    applyCustomCssVars(customColors);
  }, [customColors]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

    function applyTheme() {
      const isDark = theme === "dark" || (theme === "system" && mediaQuery.matches);
      const activeTheme: ResolvedTheme = isDark ? "dark" : "light";
      setResolvedTheme(activeTheme);

      if (isDark) {
        document.documentElement.classList.add("dark");
      } else {
        document.documentElement.classList.remove("dark");
      }
    }

    applyTheme();

    const listener = () => {
      if (theme === "system") {
        applyTheme();
      }
    };

    mediaQuery.addEventListener("change", listener);
    return () => mediaQuery.removeEventListener("change", listener);
  }, [theme]);

  function setTheme(newTheme: ThemeOption) {
    setThemeState(newTheme);
    localStorage.setItem(STORAGE_KEY, newTheme);
  }

  function toggleTheme() {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  }

  function setCustomColors(colors: CustomThemeColors) {
    setCustomColorsState(colors);
    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify(colors));
  }

  function resetCustomColors() {
    setCustomColorsState(null);
    localStorage.removeItem(CUSTOM_THEME_KEY);
  }

  const isDark = resolvedTheme === "dark";
  const tokens = getThemeTokens(resolvedTheme);
  const chartPalette = getChartPalette(resolvedTheme);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        resolvedTheme,
        isDark,
        tokens,
        chartPalette,
        setTheme,
        toggleTheme,
        customColors,
        setCustomColors,
        resetCustomColors,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
