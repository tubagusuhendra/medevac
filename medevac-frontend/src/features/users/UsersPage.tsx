import { ResourceScreen } from '../master/MasterPage'
import { users } from '../master/people'

/** `/users`: accounts and their role + vessel (User Role). Own page, not a master data tab. */
export function UsersPage() {
  return <ResourceScreen def={users} title="User dan User Role" intro="Buat akun, atur role dan kapal tempat user bekerja, reset password." />
}
