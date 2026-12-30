def refused(e):
    """A refusal is answered with its own words, never the HTML error page:
    the page shows the person those words as they are."""
    if not 400 <= (e.code or 0) < 500:
        return e
    return e.description, e.code
