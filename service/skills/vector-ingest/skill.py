"""
向量化管道：从MongoDB读取全部未向量化职位 -> 生成Embedding -> 存入ChromaDB。
支持批量处理全量未向量化职位（不再限制 100 条），可重复运行（upsert 幂等）。
"""

import os

# 国内网络：HuggingFace 直连会 SSL 证书校验失败，模型已本地缓存，强制离线加载
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

from pymongo import MongoClient
from sentence_transformers import SentenceTransformer
import chromadb

WORKSPACE = os.environ.get("JOB_INSIGHT_WORKSPACE", os.path.join(os.path.expanduser("~"), ".job-insight", "workspace"))
# 配置
MONGODB_URI = os.environ.get("MONGODB_URI", "mongodb://localhost:27017")
DB_NAME = os.environ.get("MONGODB_DB", "job_data")
COLLECTION = "job_listings"
CHROMA_PATH = os.environ.get("CHROMA_PATH", os.path.join(WORKSPACE, "chroma_db"))
BATCH_SIZE = int(os.environ.get("VECTOR_BATCH_SIZE", "200"))

# 初始化嵌入模型（本地缓存）
model = SentenceTransformer("all-MiniLM-L6-v2")

# 初始化ChromaDB
chroma_client = chromadb.PersistentClient(path=CHROMA_PATH)
collection = chroma_client.get_or_create_collection(name="job_vectors")


def main():
    mongo_client = MongoClient(MONGODB_URI)
    db = mongo_client[DB_NAME]
    jobs_coll = db[COLLECTION]

    total = jobs_coll.count_documents({"is_vectorized": {"$ne": True}})
    if total == 0:
        print("没有需要向量化的新职位。")
        mongo_client.close()
        return

    print(f"待向量化职位：{total} 条，开始分批处理（每批 {BATCH_SIZE} 条）...")
    processed = 0
    failed = 0
    while True:
        job_list = list(jobs_coll.find({"is_vectorized": {"$ne": True}}).limit(BATCH_SIZE))
        if not job_list:
            break
        docs, metas, ids = [], [], []
        for job in job_list:
            text = f"{job.get('title', '')} {job.get('company', '')} {job.get('description', '')} {job.get('location', '')}"
            docs.append(text)
            metas.append({
                "title": job.get("title", ""),
                "company": job.get("company", ""),
                "url": job.get("url", ""),
            })
            ids.append(str(job["_id"]))
        try:
            embeddings = model.encode(docs, batch_size=64, show_progress_bar=False).tolist()
            # 用 upsert：已存在的 id 覆盖更新，避免重复入库报错
            collection.upsert(embeddings=embeddings, documents=docs, metadatas=metas, ids=ids)
            job_ids = [job["_id"] for job in job_list]
            jobs_coll.update_many({"_id": {"$in": job_ids}}, {"$set": {"is_vectorized": True}})
            processed += len(job_list)
            print(f"已处理 {processed}/{total} 条", flush=True)
        except Exception as e:
            failed += len(job_list)
            print(f"本批处理失败（{len(job_list)} 条）: {e}", flush=True)
            break

    mongo_client.close()
    print(f"向量化完成：本次处理 {processed} 条，失败 {failed} 条。")
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
