"""Deep-dive reading links stay traceable to the article store."""
from app.routers.ai_news import _payload_reading_links, _reading_links


def _article(**changes) -> dict:
    item = {
        "id": "a1", "title": "Original title", "title_zh": "原文标题",
        "url": "https://example.test/a1", "source": "Source A",
        "event_key": "acme-release-model-x",
    }
    item.update(changes)
    return item


def test_reading_links_prefer_original_then_same_event_coverage() -> None:
    original = _article()
    coverage = _article(
        id="a2", title="Coverage title", title_zh="报道标题",
        url="https://example.test/a2", source="Source B",
    )
    same_url = _article(id="a3", url=original["url"], source="Source C")
    other_event = _article(
        id="a4", url="https://example.test/a4", event_key="another-event",
    )
    links = _reading_links(original, [original, coverage, same_url, other_event])

    assert [link["url"] for link in links] == [
        "https://example.test/a1", "https://example.test/a2",
    ]
    assert links[0] == {
        "url": "https://example.test/a1", "title": "原文标题",
        "source": "Source A", "relation": "original",
    }
    assert links[1]["relation"] == "coverage"


def test_reading_links_skip_unsafe_urls_and_respect_limit() -> None:
    original = _article(url="javascript:alert(1)")
    coverage = [
        _article(id=f"a{i}", url=f"https://example.test/{i}", source=f"S{i}")
        for i in range(1, 8)
    ]
    links = _reading_links(original, [original, *coverage], limit=3)

    assert len(links) == 3
    assert all(link["url"].startswith("https://") for link in links)
    assert all(link["relation"] == "coverage" for link in links)


def test_payload_links_keep_origin_after_the_article_rolls_out() -> None:
    links = _payload_reading_links({
        "article_url": "https://example.test/old",
        "article_title": "Old title", "article_title_zh": None,
        "article_source": "Source A",
    })
    assert links == [{
        "url": "https://example.test/old", "title": "Old title",
        "source": "Source A", "relation": "original",
    }]
    assert _payload_reading_links({"article_url": None}) == []


def test_payload_links_recover_a_pasted_url_topic() -> None:
    links = _payload_reading_links({
        "article_url": None, "article_source": "手动输入",
        "article_title": "https://www.anthropic.com/research/memory，这篇文章深度解读",
    })
    assert links[0]["url"] == "https://www.anthropic.com/research/memory"
    assert links[0]["title"] == "memory"
    assert links[0]["relation"] == "original"
