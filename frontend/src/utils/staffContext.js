import { createContext, useContext } from 'react'

// The signed-in team member ({ name, role, email }) for any component that
// needs to show or hide admin-only controls. The backend re-checks every
// action, so this only decides what's shown.
export const StaffContext = createContext(null)

export function useStaff() {
  return useContext(StaffContext)
}

export function useIsAdmin() {
  return useContext(StaffContext)?.role === 'admin'
}
