"""In-memory stand-in for the supabase-py client, covering the query
builder calls app.py makes. Lets the tests run the real Flask routes
without a network or a database."""
import copy
import fnmatch
import uuid


class FakeAPIError(Exception):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


class _Result:
    def __init__(self, data):
        self.data = data


# Columns that must be unique, per table (mirrors the real constraints used).
UNIQUE = {
    "processed_events": [("key",)],
    "orders": [("phone", "order_number")],
}

DEFAULTS = {
    "orders": lambda: {
        "stage": "pending", "flags": [], "call_attempts": 0, "payment_method": "cod",
        "payment_status": "none", "ready": False, "cancel_review_needed": False, "imported": False,
    },
    "followups": lambda: {"done_at": None, "auto": False},
}


def _get(row, col):
    if "->>" in col:
        a, b = col.split("->>", 1)
        return str(((row.get(a) or {}) or {}).get(b)) if (row.get(a) or {}).get(b) is not None else None
    return row.get(col)


class _Query:
    def __init__(self, db, table):
        self.db, self.table = db, table
        self.op, self.payload = "select", None
        self.filters, self._order, self._limit, self._range = [], None, None, None

    # ----- operations -----
    def select(self, *_cols, **_kw):
        self.op = "select"
        return self

    def insert(self, payload):
        self.op, self.payload = "insert", payload
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        return self

    def delete(self):
        self.op = "delete"
        return self

    # ----- filters -----
    def eq(self, col, val):
        self.filters.append(lambda r: _get(r, col) == val or (val is not None and str(_get(r, col)) == str(val)))
        return self

    def neq(self, col, val):
        self.filters.append(lambda r: _get(r, col) != val)
        return self

    def in_(self, col, vals):
        vals = list(vals)
        self.filters.append(lambda r: _get(r, col) in vals)
        return self

    def is_(self, col, val):
        if val in ("null", None):
            self.filters.append(lambda r: _get(r, col) is None)
        return self

    def ilike(self, col, pattern):
        pat = pattern.lower().replace("%", "*")
        self.filters.append(lambda r: _get(r, col) is not None and fnmatch.fnmatch(str(_get(r, col)).lower(), pat))
        return self

    def gte(self, col, val):
        self.filters.append(lambda r: _get(r, col) is not None and str(_get(r, col)) >= str(val))
        return self

    def lt(self, col, val):
        self.filters.append(lambda r: _get(r, col) is not None and str(_get(r, col)) < str(val))
        return self

    def order(self, col, desc=False):
        self._order = (col, desc)
        return self

    def limit(self, n):
        self._limit = n
        return self

    def range(self, a, b):
        self._range = (a, b)
        return self

    # ----- run -----
    def _match(self, row):
        return all(f(row) for f in self.filters)

    def execute(self):
        rows = self.db.tables.setdefault(self.table, [])
        if self.op == "insert":
            items = self.payload if isinstance(self.payload, list) else [self.payload]
            out = []
            for item in items:
                row = dict(DEFAULTS.get(self.table, dict)())
                row.update(copy.deepcopy(item))
                row.setdefault("id", str(uuid.uuid4()))
                if self.table == "staff":
                    row.setdefault("user_id", str(uuid.uuid4()))
                for cols in UNIQUE.get(self.table, []):
                    if any(all(r.get(c) == row.get(c) for c in cols) for r in rows):
                        raise FakeAPIError("duplicate key value violates unique constraint", code="23505")
                if self.db.fail_inserts.get(self.table):
                    raise FakeAPIError(f"insert into {self.table} failed")
                rows.append(row)
                out.append(copy.deepcopy(row))
            return _Result(out)
        matched = [r for r in rows if self._match(r)]
        if self.op == "update":
            for r in matched:
                r.update(copy.deepcopy(self.payload))
            return _Result([copy.deepcopy(r) for r in matched])
        if self.op == "delete":
            self.db.tables[self.table] = [r for r in rows if r not in matched]
            return _Result([copy.deepcopy(r) for r in matched])
        out = [copy.deepcopy(r) for r in matched]
        if self._order:
            col, desc = self._order
            out.sort(key=lambda r: (r.get(col) is None, str(r.get(col) or "")), reverse=desc)
        if self._range:
            a, b = self._range
            out = out[a:b + 1]
        if self._limit is not None:
            out = out[: self._limit]
        return _Result(out)


class _Bucket:
    def __init__(self, db, name):
        self.db, self.name = db, name

    def upload(self, path, file, file_options=None):
        if self.db.fail_storage:
            raise FakeAPIError("storage down")
        self.db.storage.setdefault(self.name, {})[path] = (file, file_options)
        return {"path": path}

    def get_public_url(self, path):
        return f"https://test.supabase.co/storage/v1/object/public/{self.name}/{path}"


class _Storage:
    def __init__(self, db):
        self.db = db

    def from_(self, name):
        return _Bucket(self.db, name)


class FakeSupabase:
    def __init__(self):
        self.tables = {}
        self.storage_files = {}
        self.storage_obj = _Storage(self)
        self.storage = {}
        self.fail_inserts = {}
        self.fail_storage = False

    def table(self, name):
        return _Query(self, name)

    # supabase-py exposes .storage as an attribute with .from_()
    def __getattr__(self, item):
        raise AttributeError(item)


def make_fake():
    db = FakeSupabase()
    # .storage must behave like the client's storage namespace
    storage_dict = {}
    db.storage = storage_dict

    class StorageNS(dict):
        def from_(self_inner, name):
            return _Bucket(db, name)

    ns = StorageNS()
    db.storage = ns
    return db
