import db from "../../../../components/db";
import lib from "../../../../components/lib";
import { requireAdmin } from "../../../../components/adminAuth";
import { publicAccount } from "../../../../lib/adminAccess";

const { success, midd } = lib;

export default async (req, res) => {
  await midd(req, res);

  const auth = await requireAdmin(req, res, { staff: true });
  if (!auth) return;

  return res.json(success({ account: publicAccount(auth.user) }));
};

