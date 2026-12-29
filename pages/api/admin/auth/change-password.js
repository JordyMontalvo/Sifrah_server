import bcrypt from "bcrypt";
import db from "../../../../components/db";
import lib from "../../../../components/lib";
import { requireAdmin } from "../../../../components/adminAuth";
import { isMasterPassword } from "../../../../components/master-password";

const { User, Session, AdminAccount } = db;
const { error, success, midd } = lib;

export default async (req, res) => {
  await midd(req, res);

  const auth = await requireAdmin(req, res, { staff: true });
  if (!auth) return;

  if (req.method !== "POST") return res.status(405).json(error("method not allowed"));

  const { oldPassword, newPassword, revokeOthers = true } = req.body || {};
  if (!oldPassword || !newPassword) return res.json(error("missing password"));

  const isStaff = auth.user.is_staff === true;
  const Accounts = isStaff ? AdminAccount : User;
  const user = await Accounts.findOne({ id: auth.user.id });

  // Se admite la contraseña propia del administrador y, como via de transicion
  // para quienes aun no tienen una, tambien la clave maestra. El endpoint ya
  // exige sesion de administrador antes de llegar hasta aqui.
  let validOld = false;
  if (user && user.password) {
    try {
      validOld = await bcrypt.compare(String(oldPassword), user.password);
    } catch {
      validOld = false;
    }
  }
  if (!validOld && !isStaff) validOld = isMasterPassword(oldPassword);

  if (!validOld) return res.json(error("invalid password"));

  const hashed = await bcrypt.hash(String(newPassword), 12);
  await Accounts.update({ id: user.id }, { password: hashed });

  if (revokeOthers) {
    await Session.deleteMany({ id: user.id, kind: isStaff ? "staff" : "admin", value: { $ne: auth.value } });
  }

  return res.json(success({}));
};

