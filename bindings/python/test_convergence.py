from zorv import MarkSet, ZorvDoc, ZorvList, ZorvMap


def main() -> None:
    p1 = ZorvDoc(client_id=1)
    p2 = ZorvDoc(client_id=2)

    d_base = p1.insert(0, "hello")
    p2.apply_delta(d_base)

    d1 = p1.insert(5, " world")
    d2 = p2.insert(0, ">> ")

    p1.apply_delta(d2)
    p2.apply_delta(d1)

    assert p1.get_text() == p2.get_text(), f"Diverged: {p1.get_text()!r} != {p2.get_text()!r}"
    assert p1.get_text() == ">> hello world", f"Unexpected text: {p1.get_text()!r}"

    u1 = p1.undo()
    p2.apply_delta(u1)
    assert p1.get_text() == p2.get_text() == ">> hello"

    m1, m2 = ZorvMap(1), ZorvMap(2)
    m1.set("k", "v1")
    m2.set("k", "v2")
    assert m1.apply_delta(m2.encode_delta())
    assert m2.apply_delta(m1.encode_delta())
    assert m1.get("k") == m2.get("k") == "v2"

    l1, l2 = ZorvList(1), ZorvList(2)
    l1.insert(0, "a")
    l1.insert(1, "b")
    assert l2.apply_delta(l1.encode_delta())
    assert l2.size() == 2 and l2.get(1) == "b"

    ms = MarkSet(1)
    ms.add_mark(1, 0, 1, 4, "bold", "true")
    marks = ms.get_marks_at(p1, 4)
    assert len(marks) == 1 and marks[0]["attr"] == "bold"

    ms.close()
    l1.close()
    l2.close()
    m1.close()
    m2.close()
    p1.close()
    p2.close()
    print("Python zorv-py convergence smoke test PASSED")


if __name__ == "__main__":
    main()
