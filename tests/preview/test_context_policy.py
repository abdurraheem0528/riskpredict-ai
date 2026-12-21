"""The preview root-ignore filter must default deny everywhere."""

import importlib.util
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("context_policy", ROOT / "infra/azure-preview/context_policy.py")
POLICY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(POLICY)


class ContextTests(unittest.TestCase):
    def test_node_inputs_present_in_generated_root_no_override(self):
        paths = POLICY.reviewed_paths((ROOT / POLICY.MANIFEST).read_bytes())
        self.assertIn("web/package-lock.json", paths)
        self.assertIn("web/package.json", paths)
        self.assertIn("infra/migrations/1004_agent_private.sql", paths)
        self.assertEqual((ROOT / ".dockerignore").read_text(), POLICY.ignore_file(paths))
        self.assertFalse((ROOT / (POLICY.DOCKERFILE + ".dockerignore")).exists())

    def test_reject_sensitive_paths(self):
        for candidate in ("web/.env.local", "api/secret.pem", "worker/fixtures/accounts.json",
                          "web/public/customer-uploads/private-record.json", ".git/config"):
            with self.subTest(candidate=candidate), self.assertRaises(POLICY.ContextError):
                POLICY.reviewed_paths((candidate + "\n").encode())

    def test_reject_secret_content_without_printing_the_value(self):
        for candidate in (b"Demo name <" + b"sample-person@bad-fixture.invalid>", b"-----BEGIN " + b"PRIVATE KEY-----"):
            with self.subTest(), self.assertRaises(POLICY.ContextError) as raised:
                POLICY.audit_content("api/preview_app.py", candidate)
            self.assertNotIn(candidate.decode(), str(raised.exception))

    def test_copy_must_be_exact_and_no_symlinks(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            (base / "web").mkdir()
            p = base / "web/package.json"
            p.write_bytes(b"exact")
            wanted = {"web/package.json": b"exact"}
            self.assertEqual(POLICY.check_copy(base, wanted), POLICY.digest(wanted))
            p.write_bytes(b"modified")
            with self.assertRaisesRegex(POLICY.ContextError, "source bytes changed"):
                POLICY.check_copy(base, wanted)
            p.write_bytes(b"exact")
            extra = base / "web/unreviewed"
            extra.write_bytes(b"symlink denial target")
            with self.assertRaisesRegex(POLICY.ContextError, "context paths differ"):
                POLICY.check_copy(base, wanted)
            extra.unlink()
            extra.symlink_to(p)
            with self.assertRaisesRegex(POLICY.ContextError, "Unexpected symlink"):
                POLICY.check_copy(base, wanted)


if __name__ == "__main__":
    unittest.main()
