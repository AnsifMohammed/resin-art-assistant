import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getAttendanceSettings,
  getPresenceSettings,
  putAttendanceSettings,
  putPresenceSettings,
} from "../api/workforceSettings.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { AttendanceSettings, PresenceSettings } from "../types/workforce.ts";

export function useAttendanceSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.workforceSettings.attendance,
    queryFn: ({ signal }) => getAttendanceSettings(signal),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

export function useUpdateAttendanceSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AttendanceSettings) => putAttendanceSettings(body),
    onSuccess: (res) => qc.setQueryData(queryKeys.workforceSettings.attendance, res),
  });
}

export function usePresenceSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.workforceSettings.presence,
    queryFn: ({ signal }) => getPresenceSettings(signal),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

export function useUpdatePresenceSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PresenceSettings) => putPresenceSettings(body),
    onSuccess: (res) => qc.setQueryData(queryKeys.workforceSettings.presence, res),
  });
}
