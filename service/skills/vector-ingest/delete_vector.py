import os
# -*- coding: utf-8 -*-
"""从 ChromaDB 物理删除某职位的向量。用法: python delete_vector.py <jobId>"""
import sys, os
import chromadb

WORKSPACE = os.environ.get("JOB_INSIGHT_WORKSPACE", os.path.join(os.path.expanduser("~"), ".job-insight", "workspace"))
CHROMA_PATH = os.environ.get("CHROMA_PATH", os.path.join(WORKSPACE, "chroma_db"))

def main():
    if len(sys.argv) < 2:
        print("missing job id")
        return
    job_id = sys.argv[1]
    client = chromadb.PersistentClient(path=CHROMA_PATH)
    col = client.get_or_create_collection("job_vectors")
    try:
        col.delete(ids=[job_id])
    except Exception as e:
        print("delete err:", e)
        return
    print("deleted vector", job_id)

if __name__ == "__main__":
    main()
