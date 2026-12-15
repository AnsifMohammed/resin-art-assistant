import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checkInHR, checkOutHR, getHRStatus, listAttendance, listLoginHistory } from "../api/hr.ts";

export function useHRStatus() {
  return useQuery({
    queryKey: ["hr", "status"],
    queryFn: getHRStatus,
  });
}

export function useCheckIn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (notes?: string) => checkInHR(notes),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["hr"] });
    },
  });
}

export function useCheckOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: checkOutHR,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["hr"] });
    },
  });
}

export function useAttendance(params?: {
  userId?: string;
  from?: string;
  to?: string;
  status?: string;
}) {
  return useQuery({
    queryKey: ["hr", "attendance", params],
    queryFn: () => listAttendance(params),
  });
}

export function useLoginHistory(params?: { userId?: string; page?: number; limit?: number }, enabled = true) {
  return useQuery({
    queryKey: ["hr", "login-history", params],
    queryFn: () => listLoginHistory(params),
    enabled,
  });
}
