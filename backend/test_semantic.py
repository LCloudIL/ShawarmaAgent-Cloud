from tempfile import TemporaryDirectory
import pgserver, httpx, library
from sqlalchemy import create_engine, text


def test_rank_cache_and_scope(monkeypatch):
    calls = []

    def post(url, **kw):
        parts = kw["json"]["input"]
        calls.append(parts)
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={
                "data": [{"index": n, "embedding": [1, 0]} for n, _ in enumerate(parts)]
            },
        )

    monkeypatch.setattr(httpx, "post", post)
    monkeypatch.setenv("MEMORY_EMBEDDING_KEY", "test")
    with TemporaryDirectory() as tmp:
        pg = pgserver.get_server(tmp)
        db = create_engine(
            pg.get_uri().replace("postgresql://", "postgresql+psycopg://")
        )
        try:
            with db.begin() as c:
                c.execute(text("CREATE TABLE chats(id text primary key)"))
                c.execute(text("INSERT INTO chats VALUES('a'),('b')"))
                library.init(c)
                c.execute(
                    text(
                        "INSERT INTO library_entries(id,chat_id,kind,title,body,enabled,relevant) VALUES ('1','a','memory','Author','Tolstoy',true,true)"
                    )
                )
                assert not library.context(c, "b", "books") and not calls
                assert "Tolstoy" in library.context(c, "a", "books")
                assert "Tolstoy" in library.context(c, "a", "reading")
                assert list(map(len, calls)) == [2, 1]
        finally:
            db.dispose()
            pg.cleanup()
